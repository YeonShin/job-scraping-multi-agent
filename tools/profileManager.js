const fs = require('fs');
const path = require('path');
const { getKstIsoString, loadBasePipelineConfig } = require('./filterResolver');
const { buildPlanFromQuery } = require('./platformPlanBuilder');

const DATA_DIR = path.resolve(__dirname, '..', 'data');
const DEFAULT_PROFILES_DIR = path.resolve(DATA_DIR, 'profiles');
const DEFAULT_RUNS_DIR = path.resolve(DATA_DIR, 'runs');

// ---------------------------------------------------------------------------
// 프로필(ID + 이름) 저장소 관리 (data/profiles/index.json)
// ---------------------------------------------------------------------------

/**
 * 프로필 이름을 디렉터리 접미사로 안전하게 사용할 수 있도록 특수문자·공백을 치환하고 길이를 제한합니다.
 * @param {string} name - 원본 프로필 이름
 * @returns {string}
 */
function sanitizeDirSuffix(name) {
  const cleaned = String(name || 'profile')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1F\s]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return cleaned || 'profile';
}

/**
 * 프로필 인덱스 파일(`index.json`)의 절대 경로를 반환합니다.
 * @param {string} [profilesDir]
 * @returns {string}
 */
function getIndexFilePath(profilesDir = DEFAULT_PROFILES_DIR) {
  return path.resolve(profilesDir, 'index.json');
}

/**
 * 프로필 인덱스(`index.json`)를 읽어 배열로 반환합니다. 파일이 없으면 빈 배열을 반환합니다.
 * @param {string} [profilesDir]
 * @returns {Array<object>}
 */
function loadProfileIndex(profilesDir = DEFAULT_PROFILES_DIR) {
  const indexPath = getIndexFilePath(profilesDir);
  try {
    if (fs.existsSync(indexPath)) {
      const parsed = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (e) {}
  return [];
}

/**
 * 프로필 인덱스 배열을 `index.json`에 저장합니다.
 * @param {Array<object>} entries
 * @param {string} [profilesDir]
 */
function saveProfileIndex(entries, profilesDir = DEFAULT_PROFILES_DIR) {
  fs.mkdirSync(profilesDir, { recursive: true });
  const indexPath = getIndexFilePath(profilesDir);
  const tmpPath = `${indexPath}.tmp.${Date.now()}.${Math.random().toString(36).slice(2)}`;
  fs.writeFileSync(tmpPath, JSON.stringify(entries, null, 2), 'utf8');
  fs.renameSync(tmpPath, indexPath);
}

/**
 * 기존 인덱스 항목을 기준으로 다음 프로필 ID(`p-001`, `p-002`...)를 생성합니다.
 * @param {Array<object>} indexEntries
 * @returns {string}
 */
function generateNextProfileId(indexEntries) {
  let maxNum = 0;
  for (const item of indexEntries) {
    const m = String(item.id || '').match(/^p-(\d+)$/i);
    if (m) {
      maxNum = Math.max(maxNum, parseInt(m[1], 10));
    }
  }
  const next = maxNum + 1;
  return `p-${String(next).padStart(3, '0')}`;
}

/**
 * 새 맞춤 탐색 프로필을 생성하고 전용 디렉터리(`checkpoints/`, `profile.json`) 및 인덱스를 초기화합니다.
 * @param {object} [options]
 * @param {string} options.name - 프로필 이름
 * @param {object} options.query - 원본 탐색 조건 객체
 * @param {string} [options.profilesDir]
 * @param {string} [options.catalogPath]
 * @returns {object} 생성된 프로필 문서(`profileDoc`)
 */
function createProfile(options = {}) {
  const {
    name,
    id: customId,
    query: rawQuery,
    profilesDir = DEFAULT_PROFILES_DIR,
    catalogPath
  } = options;

  const trimmedName = String(name || '').trim();
  if (!trimmedName) {
    throw new Error('[queryBuilder] 프로필 이름(--name)은 필수입니다.');
  }

  const index = loadProfileIndex(profilesDir);
  const profileId = customId ? String(customId).trim() : generateNextProfileId(index);

  if (!/^[a-zA-Z0-9_-]{2,32}$/.test(profileId)) {
    throw new Error(`[queryBuilder] 유효하지 않은 프로필 ID 형식입니다: '${profileId}' (영문/숫자/-/_ 2~32자)`);
  }
  if (index.some(p => p.id.toLowerCase() === profileId.toLowerCase())) {
    throw new Error(`[queryBuilder] 이미 존재하는 프로필 ID입니다: '${profileId}'`);
  }

  const plan = buildPlanFromQuery(rawQuery, { catalogPath });
  const dirName = `${profileId}_${sanitizeDirSuffix(trimmedName)}`;
  const profileDir = path.resolve(profilesDir, dirName);
  const checkpointsDir = path.resolve(profileDir, 'checkpoints');

  fs.mkdirSync(checkpointsDir, { recursive: true });

  const now = getKstIsoString();
  const profileDoc = {
    id: profileId,
    name: trimmedName,
    dirName,
    createdAt: now,
    updatedAt: now,
    lastRunId: null,
    filterHash: plan.filterHash,
    querySummary: plan.querySummary,
    query: plan.query,
    targets: plan.targets,
    reviewCriteria: plan.reviewCriteria
  };

  fs.writeFileSync(path.resolve(profileDir, 'profile.json'), JSON.stringify(profileDoc, null, 2), 'utf8');

  index.push({
    id: profileId,
    name: trimmedName,
    dirName,
    filterHash: plan.filterHash,
    querySummary: plan.querySummary,
    createdAt: now,
    updatedAt: now,
    lastRunId: null
  });
  saveProfileIndex(index, profilesDir);

  return profileDoc;
}

/**
 * ID 또는 이름으로 프로필을 조회하여 문서와 전용 저장소 경로들을 반환합니다.
 * 동명 프로필이 여러 개일 경우 `AMBIGUOUS_PROFILE_NAME` 에러를 발생시킵니다.
 * @param {object} [options]
 * @param {string} [options.id] - 프로필 ID
 * @param {string} [options.name] - 프로필 이름
 * @param {string} [options.profilesDir]
 * @returns {object} 프로필 문서 및 `profileDir`, `checkpointsDir`, `registryPath`, `retryPath`
 */
function resolveProfile(options = {}) {
  const { id, name, profilesDir = DEFAULT_PROFILES_DIR } = options;
  const index = loadProfileIndex(profilesDir);

  if (!id && !name) {
    throw new Error('[queryBuilder] 프로필 조회를 위해 --id 또는 --name 중 하나를 지정해야 합니다.');
  }

  let matched = null;

  if (id) {
    const targetId = String(id).trim().toLowerCase();
    matched = index.find(entry => String(entry.id).toLowerCase() === targetId);
    if (!matched) {
      const err = new Error(`[queryBuilder] ID '${id}'에 해당하는 프로필을 찾을 수 없습니다.`);
      err.code = 'PROFILE_NOT_FOUND';
      throw err;
    }
  } else {
    const targetName = String(name).trim().replace(/\s+/g, ' ').toLowerCase();
    const candidates = index.filter(
      entry => String(entry.name).trim().replace(/\s+/g, ' ').toLowerCase() === targetName
    );

    if (candidates.length === 0) {
      const err = new Error(`[queryBuilder] 이름 '${name}'에 해당하는 프로필을 찾을 수 없습니다.`);
      err.code = 'PROFILE_NOT_FOUND';
      throw err;
    }

    if (candidates.length > 1) {
      const summaryLines = candidates
        .map(c => `[${c.id}] ${c.name} (${c.querySummary})`)
        .join(' / ');
      const err = new Error(
        `[queryBuilder] 동일한 이름('${name}')의 프로필이 ${candidates.length}개 존재합니다. --id 로 정확히 지정해 주세요: ${summaryLines}`
      );
      err.code = 'AMBIGUOUS_PROFILE_NAME';
      err.candidates = candidates;
      throw err;
    }

    matched = candidates[0];
  }

  const profileDir = path.resolve(profilesDir, matched.dirName);
  const profileJsonPath = path.resolve(profileDir, 'profile.json');
  if (!fs.existsSync(profileJsonPath)) {
    throw new Error(`[queryBuilder] 프로필 데이터 파일이 손상되었거나 없습니다: ${profileJsonPath}`);
  }

  const profileDoc = JSON.parse(fs.readFileSync(profileJsonPath, 'utf8'));
  return {
    profile: profileDoc,
    profileDir,
    checkpointsDir: path.resolve(profileDir, 'checkpoints'),
    registryPath: path.resolve(profileDir, 'registry.json'),
    retryPath: path.resolve(profileDir, 'retry.jsonl')
  };
}

/**
 * 기존 프로필의 이름 또는 탐색 조건을 수정합니다.
 * 탐색 조건 해시(`filterHash`)가 변경되면 기존 체크포인트를 초기화합니다.
 * @param {object} [options]
 * @param {string} options.id - 수정할 프로필 ID
 * @param {string} [options.name] - 새 이름
 * @param {object} [options.query] - 새 탐색 조건
 * @param {string} [options.profilesDir]
 * @param {string} [options.catalogPath]
 * @returns {{ profile: object, checkpointsReset: boolean }}
 */
function updateProfile(options = {}) {
  const {
    id,
    name: newName,
    query: rawQuery,
    profilesDir = DEFAULT_PROFILES_DIR,
    catalogPath
  } = options;

  if (!id) {
    throw new Error('[queryBuilder] 프로필 수정 시에는 고유 --id 지정이 필수입니다.');
  }

  const resolved = resolveProfile({ id, profilesDir });
  const prevDoc = resolved.profile;
  const plan = rawQuery
    ? buildPlanFromQuery(rawQuery, { catalogPath })
    : {
        query: prevDoc.query,
        querySummary: prevDoc.querySummary,
        filterHash: prevDoc.filterHash,
        targets: prevDoc.targets,
        reviewCriteria: prevDoc.reviewCriteria
      };

  let checkpointsReset = false;
  if (plan.filterHash !== prevDoc.filterHash && fs.existsSync(resolved.checkpointsDir)) {
    const existingSites = fs.readdirSync(resolved.checkpointsDir);
    if (existingSites.length > 0) {
      const backupDir = path.resolve(resolved.profileDir, `checkpoints_backup_${Date.now()}`);
      fs.renameSync(resolved.checkpointsDir, backupDir);
      fs.mkdirSync(resolved.checkpointsDir, { recursive: true });
      checkpointsReset = true;
    }
  }

  const now = getKstIsoString();
  const updatedDoc = {
    ...prevDoc,
    name: newName ? String(newName).trim() : prevDoc.name,
    updatedAt: now,
    filterHash: plan.filterHash,
    querySummary: plan.querySummary,
    query: plan.query,
    targets: plan.targets,
    reviewCriteria: plan.reviewCriteria
  };

  fs.writeFileSync(path.resolve(resolved.profileDir, 'profile.json'), JSON.stringify(updatedDoc, null, 2), 'utf8');

  const index = loadProfileIndex(profilesDir);
  const idx = index.findIndex(e => String(e.id).toLowerCase() === String(prevDoc.id).toLowerCase());
  if (idx >= 0) {
    index[idx] = {
      ...index[idx],
      name: updatedDoc.name,
      filterHash: updatedDoc.filterHash,
      querySummary: updatedDoc.querySummary,
      updatedAt: now
    };
    saveProfileIndex(index, profilesDir);
  }

  return { profile: updatedDoc, checkpointsReset };
}

/**
 * 실행 세션(`data/runs/{runId}/`)에 `custom_plan.json`과 `pipeline_custom.json`을 생성·기록합니다.
 * @param {object} params
 * @returns {object} 생성된 파일 경로 및 계획/파이프라인 설정 객체
 */
function writeRunPlanFiles({
  runId,
  runsDir = DEFAULT_RUNS_DIR,
  baseConfigPath,
  mode,
  ephemeral,
  profileId = null,
  profileName = null,
  profileDir = null,
  checkpointsDir = null,
  registryPath,
  retryPath,
  plan,
  maxQueuedOverride = null,
  maxPagesOverride = null
}) {
  if (!runId) {
    throw new Error('[queryBuilder] runId(--run)는 필수입니다.');
  }

  const runDir = path.resolve(runsDir, runId);
  fs.mkdirSync(runDir, { recursive: true });

  const baseCfg = loadBasePipelineConfig(baseConfigPath);
  const maxQueuedPerTrack = maxQueuedOverride || plan.query.maxQueuedPerTrack || baseCfg.maxQueuedPerTrack || 100;
  const maxPagesPerTrack = maxPagesOverride || plan.query.maxPagesPerTrack || baseCfg.maxPagesPerTrack || 20;

  const expectedFilters = {};
  for (const [site, t] of Object.entries(plan.targets)) {
    expectedFilters[`${site}_${t.track}`] = t.expectedFilters || [];
  }

  const pipelineCustom = {
    mode,
    ephemeral: Boolean(ephemeral),
    profileId,
    profileName,
    profileDir,
    checkpointsDir: ephemeral ? null : checkpointsDir,
    registryPath,
    retryPath,
    windowSize: baseCfg.windowSize || 3,
    maxQueuedPerTrack,
    maxPagesPerTrack,
    maxPhase2Pages: baseCfg.maxPhase2Pages || 10,
    reviewBatchSize: baseCfg.reviewBatchSize || 12,
    suspectSimilarity: typeof baseCfg.suspectSimilarity === 'number' ? baseCfg.suspectSimilarity : 0.7,
    jumpEnabled: baseCfg.jumpEnabled || { saramin: true, jobkorea: false, wanted: false },
    expectedFilters,
    allowedJobCategories: plan.reviewCriteria?.roles?.recommendedCategories || []
  };

  const customPlan = {
    runId,
    mode,
    ephemeral: Boolean(ephemeral),
    profileId,
    profileName,
    filterHash: plan.filterHash,
    querySummary: plan.querySummary,
    query: plan.query,
    targets: plan.targets,
    reviewCriteria: plan.reviewCriteria,
    createdAt: getKstIsoString()
  };

  const customPlanPath = path.resolve(runDir, 'custom_plan.json');
  const pipelineCustomPath = path.resolve(runDir, 'pipeline_custom.json');

  fs.writeFileSync(customPlanPath, JSON.stringify(customPlan, null, 2), 'utf8');
  fs.writeFileSync(pipelineCustomPath, JSON.stringify(pipelineCustom, null, 2), 'utf8');

  return {
    runId,
    runDir,
    customPlanPath,
    pipelineCustomPath,
    customPlan,
    pipelineCustom
  };
}

/**
 * 저장된 프로필을 불러와 새 실행 세션(`runId`)용 계획 파일들을 초기화하고 최근 실행 이력을 갱신합니다.
 * @param {object} [options]
 * @returns {object} `writeRunPlanFiles` 결과 객체
 */
function initRunFromProfile(options = {}) {
  const {
    id,
    name,
    runId,
    profilesDir = DEFAULT_PROFILES_DIR,
    runsDir = DEFAULT_RUNS_DIR,
    baseConfigPath,
    catalogPath,
    maxQueuedPerTrack,
    maxPagesPerTrack
  } = options;

  const resolved = resolveProfile({ id, name, profilesDir });
  const profileDoc = resolved.profile;
  const freshPlan = buildPlanFromQuery(profileDoc.query, { catalogPath });

  const written = writeRunPlanFiles({
    runId,
    runsDir,
    baseConfigPath,
    mode: 'profile',
    ephemeral: false,
    profileId: profileDoc.id,
    profileName: profileDoc.name,
    profileDir: resolved.profileDir,
    checkpointsDir: resolved.checkpointsDir,
    registryPath: resolved.registryPath,
    retryPath: resolved.retryPath,
    plan: freshPlan,
    maxQueuedOverride: maxQueuedPerTrack || null,
    maxPagesOverride: maxPagesPerTrack || null
  });

  const now = getKstIsoString();
  profileDoc.lastRunId = runId;
  profileDoc.updatedAt = now;
  fs.writeFileSync(path.resolve(resolved.profileDir, 'profile.json'), JSON.stringify(profileDoc, null, 2), 'utf8');

  const index = loadProfileIndex(profilesDir);
  const idx = index.findIndex(e => String(e.id).toLowerCase() === String(profileDoc.id).toLowerCase());
  if (idx >= 0) {
    index[idx].lastRunId = runId;
    index[idx].updatedAt = now;
    saveProfileIndex(index, profilesDir);
  }

  return written;
}

/**
 * 프로필을 영구 저장하지 않는 1회성(`ephemeral`) 맞춤 탐색 세션을 초기화합니다.
 * @param {object} [options]
 * @returns {object} `writeRunPlanFiles` 결과 객체
 */
function initEphemeralRun(options = {}) {
  const {
    runId,
    name = '일회성 맞춤 조사',
    query: rawQuery,
    runsDir = DEFAULT_RUNS_DIR,
    baseConfigPath,
    catalogPath,
    maxQueuedPerTrack,
    maxPagesPerTrack
  } = options;

  if (!runId) {
    throw new Error('[queryBuilder] runId(--run)는 필수입니다.');
  }

  const runDir = path.resolve(runsDir, runId);
  const plan = buildPlanFromQuery(rawQuery, { catalogPath });

  return writeRunPlanFiles({
    runId,
    runsDir,
    baseConfigPath,
    mode: 'ephemeral',
    ephemeral: true,
    profileId: null,
    profileName: name,
    profileDir: null,
    checkpointsDir: null,
    registryPath: path.resolve(runDir, 'ephemeral_registry.json'),
    retryPath: path.resolve(runDir, 'ephemeral_retry.jsonl'),
    plan,
    maxQueuedOverride: maxQueuedPerTrack || null,
    maxPagesOverride: maxPagesPerTrack || null
  });
}

/**
 * 등록된 모든 프로필 목록을 체크포인트 사이트 현황 및 누적 레지스트리 건수와 함께 반환합니다.
 * @param {string} [profilesDir]
 * @returns {Array<object>}
 */
function listProfiles(profilesDir = DEFAULT_PROFILES_DIR) {
  const index = loadProfileIndex(profilesDir);
  return index.map(entry => {
    const cpDir = path.resolve(profilesDir, entry.dirName, 'checkpoints');
    const regPath = path.resolve(profilesDir, entry.dirName, 'registry.json');
    const checkpointSites = [];
    if (fs.existsSync(cpDir)) {
      for (const d of fs.readdirSync(cpDir, { withFileTypes: true })) {
        if (d.isDirectory() && fs.existsSync(path.resolve(cpDir, d.name, 'custom.json'))) {
          checkpointSites.push(d.name);
        }
      }
    }
    let registryCount = 0;
    if (fs.existsSync(regPath)) {
      try {
        registryCount = Object.keys(JSON.parse(fs.readFileSync(regPath, 'utf8'))).length;
      } catch (e) {}
    }
    return {
      ...entry,
      checkpointSites,
      registryCount
    };
  });
}

/**
 * 특정 `runId`의 `pipeline_custom.json`을 로드합니다. 존재하지 않거나 파싱 실패 시 `null`을 반환합니다.
 * @param {string} runId
 * @param {string} [runsDir]
 * @returns {object|null}
 */
function loadRunCustomConfig(runId, runsDir = DEFAULT_RUNS_DIR) {
  if (!runId) return null;
  const base = runsDir ? path.resolve(runsDir) : DEFAULT_RUNS_DIR;
  const p = path.resolve(base, runId, 'pipeline_custom.json');
  try {
    if (fs.existsSync(p)) {
      return JSON.parse(fs.readFileSync(p, 'utf8'));
    }
  } catch (e) {}
  return null;
}

module.exports = {
  createProfile,
  resolveProfile,
  updateProfile,
  initRunFromProfile,
  initEphemeralRun,
  listProfiles,
  loadRunCustomConfig,
  DEFAULT_PROFILES_DIR,
  DEFAULT_RUNS_DIR
};
