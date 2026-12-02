const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.resolve(__dirname, '..', 'data');
const DEFAULT_PROFILES_DIR = path.resolve(DATA_DIR, 'profiles');
const DEFAULT_RUNS_DIR = path.resolve(DATA_DIR, 'runs');
const DEFAULT_FILTERS_DIR = path.resolve(__dirname, '..', 'config', 'filters');
const DEFAULT_CATALOG_PATH = path.resolve(__dirname, '..', 'config', 'filterCatalog.json');
const DEFAULT_PIPELINE_CONFIG_PATH = path.resolve(__dirname, '..', 'config', 'pipeline.json');

/**
 * KST(+09:00) 기준 ISO 8601 타임스탬프 문자열을 반환합니다.
 * @param {Date} [date] - 변환할 Date 객체 (기본값: 현재 시각)
 * @returns {string}
 */
function getKstIsoString(date = new Date()) {
  const s = new Date(date.getTime() + 9 * 60 * 60 * 1000).toISOString();
  return `${s.slice(0, 19)}+09:00`;
}

/**
 * 필터 카탈로그를 로드합니다.
 * 디렉터리 경로(또는 기본 `config/filters/`)이면 플랫폼별 JSON을 병합하고,
 * 단일 파일 경로이면 해당 JSON을 그대로 읽습니다.
 * @param {string} [catalogPath] - 카탈로그 파일 또는 디렉터리 경로
 * @returns {object} 통합 필터 카탈로그 객체
 */
function loadCatalog(catalogPath) {
  if (catalogPath) {
    const resolved = path.resolve(catalogPath);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
      return JSON.parse(fs.readFileSync(resolved, 'utf8'));
    }
    return loadCatalogFromDir(resolved);
  }
  if (fs.existsSync(DEFAULT_FILTERS_DIR)) {
    return loadCatalogFromDir(DEFAULT_FILTERS_DIR);
  }
  return JSON.parse(fs.readFileSync(DEFAULT_CATALOG_PATH, 'utf8'));
}

/**
 * 플랫폼별로 분리된 필터 카탈로그 디렉터리(`common.json`, `saramin.json`,
 * `wanted.json`, `jobkorea.json`)를 읽어 하나의 카탈로그 구조로 병합합니다.
 * @param {string} filtersDir - 필터 디렉터리 경로
 * @returns {object}
 */
function loadCatalogFromDir(filtersDir) {
  const readJson = (name) => JSON.parse(fs.readFileSync(path.resolve(filtersDir, name), 'utf8'));
  const common = readJson('common.json');
  const saraminRaw = readJson('saramin.json');
  const wantedRaw = readJson('wanted.json');
  const jobkoreaRaw = readJson('jobkorea.json');

  const stripMeta = ({ site, description, endpoint, ...rest }) => rest;

  return {
    ...common,
    endpoints: {
      saramin: saraminRaw.endpoint,
      wanted: wantedRaw.endpoint,
      jobkorea: jobkoreaRaw.endpoint
    },
    platforms: {
      saramin: stripMeta(saraminRaw),
      wanted: stripMeta(wantedRaw),
      jobkorea: stripMeta(jobkoreaRaw)
    }
  };
}

/**
 * 기본 파이프라인 설정(`config/pipeline.json`)을 로드합니다.
 * 파일이 없거나 파싱에 실패하면 내장 기본값을 반환합니다.
 * @param {string} [configPath] - 설정 파일 경로
 * @returns {object}
 */
function loadBasePipelineConfig(configPath) {
  const p = configPath ? path.resolve(configPath) : DEFAULT_PIPELINE_CONFIG_PATH;
  try {
    if (fs.existsSync(p)) {
      return JSON.parse(fs.readFileSync(p, 'utf8'));
    }
  } catch (e) {}
  return {
    windowSize: 3,
    maxQueuedPerTrack: 100,
    maxPagesPerTrack: 20,
    maxPhase2Pages: 10,
    reviewBatchSize: 12,
    suspectSimilarity: 0.7,
    jumpEnabled: { saramin: true, jobkorea: false, wanted: false }
  };
}

/**
 * 조회 키 비교를 위해 문자열을 소문자·기호 제거 형태로 정규화합니다.
 * @param {string} str - 원본 문자열
 * @returns {string}
 */
function normalizeLookupToken(str) {
  return String(str || '')
    .trim()
    .toLowerCase()
    .replace(/[\s·/\-_(),.]+/g, '');
}

/**
 * 배열에서 falsy 값을 제거하고 중복 없는 새 배열을 반환합니다.
 * @param {Array} arr
 * @returns {Array}
 */
function uniqueArray(arr) {
  return Array.from(new Set((arr || []).filter(Boolean)));
}

/**
 * 단일 문자열(쉼표 구분 포함) 또는 배열을 trim된 비어 있지 않은 문자열 배열로 변환합니다.
 * @param {string|Array<string>} val
 * @returns {Array<string>}
 */
function toStringArray(val) {
  if (!val) return [];
  if (Array.isArray(val)) return val.map(v => String(v).trim()).filter(Boolean);
  if (typeof val === 'string') {
    return val.split(',').map(s => s.trim()).filter(Boolean);
  }
  return [];
}

/**
 * { code: label } 또는 { id: { label, ... } } 형태의 플랫폼 소분류 맵에서 코드 또는 라벨로 항목 검색
 */
function findInPlatformMap(mapObj, rawInput) {
  if (!mapObj || !rawInput) return [];
  const trimmed = String(rawInput).trim();
  const token = normalizeLookupToken(trimmed);
  const matches = [];

  // 1. 정확히 키(코드/DOM ID) 일치
  if (Object.prototype.hasOwnProperty.call(mapObj, trimmed)) {
    const val = mapObj[trimmed];
    return [{ key: trimmed, value: val, label: typeof val === 'string' ? val : (val.label || trimmed) }];
  }

  // 2. 정규화된 라벨 일치 (코스닥<->코스닥상장, 인턴<->인턴직 등 접미어 차이 흡수)
  const stripSuffix = s => s.replace(/(상장|직)$/, '');
  for (const [k, val] of Object.entries(mapObj)) {
    const lbl = typeof val === 'string' ? val : (val.label || '');
    const cleanLbl = lbl.replace(/\s*\([^)]*\)$/, '').trim();
    const normLbl = normalizeLookupToken(lbl);
    const normClean = normalizeLookupToken(cleanLbl);
    if (
      normalizeLookupToken(k) === token ||
      normLbl === token ||
      normClean === token ||
      (token.length >= 2 && stripSuffix(normClean) === stripSuffix(token))
    ) {
      matches.push({ key: k, value: val, label: lbl });
    }
  }
  if (matches.length > 0) return matches;

  // 3. 시·도 접두어가 붙은 지역 라벨 일치 (예: "영등포구" -> "서울 영등포구", "수지구" -> "용인시 수지구")
  for (const [k, val] of Object.entries(mapObj)) {
    const lbl = typeof val === 'string' ? val : (val.label || '');
    const cleanLbl = lbl.replace(/\s*\([^)]*\)$/, '').trim();
    const parts = cleanLbl.split(/\s+/);
    if (parts.length >= 2) {
      const withoutFirst = normalizeLookupToken(parts.slice(1).join(' '));
      const lastPart = normalizeLookupToken(parts[parts.length - 1]);
      if (withoutFirst === token || (token.length >= 2 && lastPart === token)) {
        matches.push({ key: k, value: val, label: lbl });
      }
    }
  }
  return matches;
}

/**
 * 공통 개념 섹션에서 우선 찾고, 없으면 null 반환
 */
function tryResolveConceptKey(sectionMap, rawInput) {
  if (!sectionMap || !rawInput) return null;
  const trimmed = String(rawInput).trim();
  if (sectionMap[trimmed]) return trimmed;
  const lower = trimmed.toLowerCase();
  if (sectionMap[lower]) return lower;

  const token = normalizeLookupToken(trimmed);
  for (const [key, entry] of Object.entries(sectionMap)) {
    if (normalizeLookupToken(key) === token) return key;
    if (entry.label && normalizeLookupToken(entry.label) === token) return key;
    if (Array.isArray(entry.aliases) && entry.aliases.some(a => normalizeLookupToken(a) === token)) {
      return key;
    }
  }
  return null;
}

/**
 * 직무 토큰 1개를 3대 플랫폼 소분류 조각(fragment)으로 해석
 * - 공통 개념(roles)에 있으면 3개 사이트 매핑 반환
 * - 없으면 platforms.saramin(대분류/직무/스킬), platforms.wanted(전 직군 소분류), platforms.jobkorea(전 소분류)에서 직접 매칭!
 */
function resolveRoleFragment(rawRole, cat) {
  const conceptKey = tryResolveConceptKey(cat.roles, rawRole);
  if (conceptKey) {
    const r = cat.roles[conceptKey];
    return {
      token: conceptKey,
      label: r.label || conceptKey,
      defaultJobCategory: r.defaultJobCategory || '소프트웨어',
      isWildcardAll: conceptKey === 'it_all',
      isPublisher: conceptKey === 'publisher',
      saramin: {
        cat_mcls: r.saramin?.cat_mcls || [],
        cat_kewd: r.saramin?.cat_kewd || []
      },
      wanted: {
        categoryId: r.wanted?.categoryId || '518',
        wildcardCategory: Array.isArray(r.wanted?.selected) && r.wanted.selected.length === 0,
        selected: r.wanted?.selected || []
      },
      jobkorea: r.jobkorea || []
    };
  }

  // 플랫폼 소분류 직접 검색 (조립식 매칭)
  const plat = cat.platforms || {};
  const sMcls = findInPlatformMap(plat.saramin?.cat_mcls, rawRole);
  const sRoles = findInPlatformMap(plat.saramin?.cat_kewd_roles, rawRole);
  const sSkills = findInPlatformMap(plat.saramin?.cat_kewd_skills, rawRole);

  let wCatId = '518';
  let wWildcard = false;
  const wSelected = [];
  const wCatMatch = findInPlatformMap(plat.wanted?.categories, rawRole);
  if (wCatMatch.length > 0) {
    wCatId = wCatMatch[0].key;
    wWildcard = true;
  } else if (plat.wanted?.roles_by_category) {
    for (const [cid, subMap] of Object.entries(plat.wanted.roles_by_category)) {
      const found = findInPlatformMap(subMap, rawRole);
      if (found.length > 0) {
        wCatId = cid;
        wSelected.push(...found.map(f => f.key));
        break;
      }
    }
  }

  const jkDuties = [];
  const jkStep1Match = findInPlatformMap(plat.jobkorea?.duty_step1, rawRole);
  if (jkStep1Match.length > 0 && jkStep1Match[0].key === 'duty_step1_10031') {
    jkDuties.push(...Object.values(plat.jobkorea?.duty_it_step2 || {}));
  } else {
    const jkItMatch = findInPlatformMap(plat.jobkorea?.duty_it_step2, rawRole);
    const jkPlanMatch = findInPlatformMap(plat.jobkorea?.duty_planning_step2, rawRole);
    jkDuties.push(...jkItMatch.map(m => m.value), ...jkPlanMatch.map(m => m.value));
  }

  const matchedAny =
    sMcls.length > 0 || sRoles.length > 0 || sSkills.length > 0 ||
    wWildcard || wSelected.length > 0 || jkDuties.length > 0;

  if (!matchedAny) {
    throw new Error(
      `[queryBuilder] 직무 소분류 '${rawRole}'를 카탈로그에서 찾을 수 없습니다. 'node tools/queryBuilder.js catalog --section roles'로 지원 목록을 확인하세요.`
    );
  }

  return {
    token: String(rawRole).trim(),
    label: String(rawRole).trim(),
    defaultJobCategory: '소프트웨어',
    isWildcardAll: sMcls.length > 0 || wWildcard,
    isPublisher: normalizeLookupToken(rawRole).includes('퍼블리셔'),
    saramin: {
      cat_mcls: sMcls.map(m => m.key),
      cat_kewd: uniqueArray([...sRoles.map(m => m.key), ...sSkills.map(m => m.key)])
    },
    wanted: {
      categoryId: wCatId,
      wildcardCategory: wWildcard,
      selected: uniqueArray(wSelected)
    },
    jobkorea: jkDuties
  };
}

/**
 * 기업규모/기업형태 토큰 1개를 3대 플랫폼 소분류 조각으로 해석
 */
function resolveCompanyScaleFragment(rawScale, cat) {
  const conceptKey = tryResolveConceptKey(cat.companyScale, rawScale);
  if (conceptKey) {
    const s = cat.companyScale[conceptKey];
    return {
      token: conceptKey,
      label: s.label || conceptKey,
      notionScales: s.notionScales || [],
      saramin: s.saramin || [],
      jobkorea: s.jobkorea || []
    };
  }

  const plat = cat.platforms || {};
  const sMatch = findInPlatformMap(plat.saramin?.company_type, rawScale);
  const jkMatch = findInPlatformMap(plat.jobkorea?.cotype, rawScale);

  if (sMatch.length === 0 && jkMatch.length === 0) {
    throw new Error(`[queryBuilder] 기업형태 소분류 '${rawScale}'를 카탈로그에서 찾을 수 없습니다.`);
  }

  return {
    token: String(rawScale).trim(),
    label: String(rawScale).trim(),
    notionScales: [],
    saramin: sMatch.map(m => m.key),
    jobkorea: jkMatch.map(m => m.value)
  };
}

/**
 * 고용형태 토큰 1개를 3대 플랫폼 소분류 조각으로 해석
 */
function resolveEmploymentFragment(rawType, cat) {
  const conceptKey = tryResolveConceptKey(cat.employmentType, rawType);
  if (conceptKey) {
    const e = cat.employmentType[conceptKey];
    return {
      token: conceptKey,
      label: e.label || conceptKey,
      notionTypes: e.notionTypes || [],
      saramin: e.saramin || [],
      wanted: e.wanted || [],
      wantedAltApply: e.wantedAltApply || [],
      jobkorea: e.jobkorea || []
    };
  }

  const plat = cat.platforms || {};
  const sMatch = findInPlatformMap(plat.saramin?.job_type, rawType);
  const wMatch = findInPlatformMap(plat.wanted?.employment_types, rawType);
  const wAltMatch = findInPlatformMap(plat.wanted?.additional_apply_types, rawType);
  const jkMatch = findInPlatformMap(plat.jobkorea?.jobtype, rawType);

  if (sMatch.length === 0 && wMatch.length === 0 && wAltMatch.length === 0 && jkMatch.length === 0) {
    throw new Error(`[queryBuilder] 고용형태 소분류 '${rawType}'를 카탈로그에서 찾을 수 없습니다.`);
  }

  return {
    token: String(rawType).trim(),
    label: String(rawType).trim(),
    notionTypes: [],
    saramin: sMatch.map(m => m.key),
    wanted: wMatch.map(m => m.key),
    wantedAltApply: wAltMatch.map(m => m.key),
    jobkorea: jkMatch.map(m => m.value)
  };
}

/**
 * 지역 토큰 1개를 3대 플랫폼 소분류 조각으로 해석 (시·도 및 모든 구·군 세부 소분류 지원!)
 */
function resolveLocationFragment(rawLoc, cat) {
  const conceptKey = tryResolveConceptKey(cat.locations, rawLoc);
  if (conceptKey) {
    if (conceptKey === 'all') return null;
    const l = cat.locations[conceptKey];
    return {
      token: conceptKey,
      label: l.label || conceptKey,
      saramin: {
        loc_mcd: l.saramin?.loc_mcd || [],
        loc_cd: l.saramin?.loc_cd || []
      },
      wanted: l.wanted || [],
      jobkorea: l.jobkorea || []
    };
  }

  const plat = cat.platforms || {};
  const sMcd = findInPlatformMap(plat.saramin?.locations?.loc_mcd, rawLoc);
  const sSeoul = findInPlatformMap(plat.saramin?.locations?.seoul_loc_cd, rawLoc);
  const sGg = findInPlatformMap(plat.saramin?.locations?.gyeonggi_loc_cd, rawLoc);
  const wLoc = findInPlatformMap(plat.wanted?.locations, rawLoc);

  const jkStep1 = findInPlatformMap(plat.jobkorea?.locations?.step1, rawLoc);
  const jkSeoul = findInPlatformMap(plat.jobkorea?.locations?.seoul_districts, rawLoc);
  const jkGg = findInPlatformMap(plat.jobkorea?.locations?.gyeonggi_districts, rawLoc);

  const jkResolved = [
    ...jkSeoul.map(m => m.value),
    ...jkGg.map(m => m.value),
    ...(jkSeoul.length === 0 && jkGg.length === 0
      ? jkStep1.map(m => ({
          step1Id: m.value.step1Id,
          step1Label: m.value.label,
          districtValue: m.value.value,
          label: `${m.value.label} 전체`
        }))
      : [])
  ];

  // 원티드는 경기도 구 단위(예: 용인시 수지구 -> 용인시)가 시 단위로 제공되므로 시 이름으로도 보조 검색
  let wKeys = wLoc.map(m => m.key);
  if (wKeys.length === 0 && String(rawLoc).includes('시')) {
    const cityOnly = String(rawLoc).trim().split(/\s+/)[0];
    wKeys = findInPlatformMap(plat.wanted?.locations, cityOnly).map(m => m.key);
  }

  if (sMcd.length === 0 && sSeoul.length === 0 && sGg.length === 0 && wKeys.length === 0 && jkResolved.length === 0) {
    throw new Error(`[queryBuilder] 근무지역 소분류 '${rawLoc}'를 카탈로그에서 찾을 수 없습니다.`);
  }

  return {
    token: String(rawLoc).trim(),
    label: String(rawLoc).trim(),
    saramin: {
      loc_mcd: sMcd.map(m => m.key),
      loc_cd: uniqueArray([...sSeoul.map(m => m.key), ...sGg.map(m => m.key)])
    },
    wanted: uniqueArray(wKeys),
    jobkorea: jkResolved
  };
}

/**
 * 플랫폼별 직접 조립 옵션(platformFilters) 해석
 */
function normalizePlatformFilters(rawPf = {}, cat) {
  if (!rawPf || typeof rawPf !== 'object') return null;
  const plat = cat.platforms || {};
  const result = {};

  if (rawPf.saramin && typeof rawPf.saramin === 'object') {
    const ps = rawPf.saramin;
    const resolveKeys = (inputs, maps) => uniqueArray(
      toStringArray(inputs).flatMap(inp => {
        for (const mp of maps) {
          const found = findInPlatformMap(mp, inp);
          if (found.length > 0) return found.map(f => f.key);
        }
        throw new Error(`[queryBuilder] 사람인 소분류 '${inp}'를 찾을 수 없습니다.`);
      })
    );

    result.saramin = {
      cat_mcls: resolveKeys(ps.cat_mcls, [plat.saramin?.cat_mcls]),
      cat_kewd: resolveKeys(ps.cat_kewd, [plat.saramin?.cat_kewd_roles, plat.saramin?.cat_kewd_skills]),
      company_type: resolveKeys(ps.company_type, [plat.saramin?.company_type]),
      job_type: resolveKeys(ps.job_type, [plat.saramin?.job_type]),
      loc_mcd: resolveKeys(ps.loc_mcd, [plat.saramin?.locations?.loc_mcd]),
      loc_cd: resolveKeys(ps.loc_cd, [plat.saramin?.locations?.seoul_loc_cd, plat.saramin?.locations?.gyeonggi_loc_cd]),
      workday: resolveKeys(ps.workday, [plat.saramin?.workday])
    };
  }

  if (rawPf.wanted && typeof rawPf.wanted === 'object') {
    const pw = rawPf.wanted;
    let catId = pw.categoryId ? String(pw.categoryId).trim() : null;
    if (catId && !plat.wanted?.categories?.[catId]) {
      const foundCat = findInPlatformMap(plat.wanted?.categories, catId);
      if (foundCat.length > 0) catId = foundCat[0].key;
      else throw new Error(`[queryBuilder] 원티드 직군 대분류 '${catId}'를 찾을 수 없습니다.`);
    }

    const allRoleMaps = Object.values(plat.wanted?.roles_by_category || {});
    const resolveWKeys = (inputs, maps, labelName) => uniqueArray(
      toStringArray(inputs).flatMap(inp => {
        for (const mp of maps) {
          const found = findInPlatformMap(mp, inp);
          if (found.length > 0) return found.map(f => f.key);
        }
        throw new Error(`[queryBuilder] 원티드 ${labelName} 소분류 '${inp}'를 찾을 수 없습니다.`);
      })
    );

    result.wanted = {
      ...(catId ? { categoryId: catId } : {}),
      selected: resolveWKeys(pw.selected, allRoleMaps, '직무'),
      locations: resolveWKeys(pw.locations, [plat.wanted?.locations], '지역'),
      employment_types: resolveWKeys(pw.employment_types, [plat.wanted?.employment_types], '고용형태'),
      additional_apply_types: resolveWKeys(pw.additional_apply_types, [plat.wanted?.additional_apply_types], '추가조건'),
      user_tags: resolveWKeys(pw.user_tags, [plat.wanted?.user_tags], '기업태그')
    };
  }

  if (rawPf.jobkorea && typeof rawPf.jobkorea === 'object') {
    const pj = rawPf.jobkorea;
    const resolveJkObjs = (inputs, maps, labelName) => {
      const out = [];
      for (const inp of toStringArray(inputs)) {
        let matched = false;
        for (const mp of maps) {
          const found = findInPlatformMap(mp, inp);
          if (found.length > 0) {
            out.push(...found.map(f => f.value));
            matched = true;
            break;
          }
        }
        if (!matched) {
          throw new Error(`[queryBuilder] 잡코리아 ${labelName} 소분류 '${inp}'를 찾을 수 없습니다.`);
        }
      }
      return out;
    };

    result.jobkorea = {
      duties: resolveJkObjs(pj.duties, [plat.jobkorea?.duty_it_step2, plat.jobkorea?.duty_planning_step2], '직무'),
      companyTypes: resolveJkObjs(pj.companyTypes, [plat.jobkorea?.cotype], '기업형태'),
      jobTypes: resolveJkObjs(pj.jobTypes, [plat.jobkorea?.jobtype], '고용형태'),
      careers: resolveJkObjs(pj.careers, [plat.jobkorea?.career], '경력'),
      edus: resolveJkObjs(pj.edus, [plat.jobkorea?.edu], '학력'),
      districts: resolveJkObjs(pj.districts, [plat.jobkorea?.locations?.seoul_districts, plat.jobkorea?.locations?.gyeonggi_districts], '지역')
    };
  }

  return Object.keys(result).length > 0 ? result : null;
}

/**
 * 사용자 쿼리 정규화 및 조각(fragments) 해석
 */
function parseAndResolveQuery(rawQuery = {}, catalog) {
  const cat = catalog || loadCatalog();

  const pfInput = rawQuery.platformFilters || {
    ...(rawQuery.saramin ? { saramin: rawQuery.saramin } : {}),
    ...(rawQuery.wanted ? { wanted: rawQuery.wanted } : {}),
    ...(rawQuery.jobkorea ? { jobkorea: rawQuery.jobkorea } : {})
  };
  const platformFilters = normalizePlatformFilters(pfInput, cat);

  const rawRoles = toStringArray(rawQuery.roles || rawQuery.role);
  const hasPlatformRole = Boolean(
    (platformFilters?.saramin?.cat_mcls?.length || platformFilters?.saramin?.cat_kewd?.length) ||
    platformFilters?.wanted?.selected?.length ||
    platformFilters?.jobkorea?.duties?.length
  );

  if (rawRoles.length === 0 && !hasPlatformRole) {
    throw new Error('[queryBuilder] 최소 1개 이상의 직무(roles 또는 플랫폼별 직무 소분류)를 지정해야 합니다. (예: ["it_all"], ["frontend"], ["자바 개발자"])');
  }

  const roleFragments = rawRoles.map(r => resolveRoleFragment(r, cat));

  const careerRaw = rawQuery.career ? String(rawQuery.career).trim() : 'entry';
  const careerKey = tryResolveConceptKey(cat.career, careerRaw);
  if (!careerKey) {
    throw new Error(`[queryBuilder] 알 수 없는 경력(career) 값입니다: '${careerRaw}'`);
  }

  const scaleFragments = toStringArray(rawQuery.companyScale || rawQuery.scale).map(s =>
    resolveCompanyScaleFragment(s, cat)
  );
  const empFragments = toStringArray(rawQuery.employmentType || rawQuery.jobType).map(e =>
    resolveEmploymentFragment(e, cat)
  );
  const locFragments = toStringArray(rawQuery.locations || rawQuery.location)
    .map(l => resolveLocationFragment(l, cat))
    .filter(Boolean);

  const remote = Boolean(rawQuery.remote);
  const keywords = uniqueArray(toStringArray(rawQuery.keywords || rawQuery.keyword));
  const excludeKeywords = uniqueArray(toStringArray(rawQuery.excludeKeywords || rawQuery.excludeKeyword));

  const validSites = ['saramin', 'jobkorea', 'wanted'];
  const requestedSites = toStringArray(rawQuery.sites || rawQuery.site).map(s => s.toLowerCase());
  const sites = requestedSites.length > 0
    ? uniqueArray(requestedSites.map(s => {
        if (!validSites.includes(s)) {
          throw new Error(`[queryBuilder] 지원하지 않는 플랫폼입니다: '${s}' (허용: saramin, jobkorea, wanted)`);
        }
        return s;
      }))
    : [...validSites];

  const allowedJobCategories = uniqueArray(toStringArray(rawQuery.allowedJobCategories));
  const maxQueuedPerTrack = rawQuery.maxQueuedPerTrack ? parseInt(rawQuery.maxQueuedPerTrack, 10) : null;
  const maxPagesPerTrack = rawQuery.maxPagesPerTrack ? parseInt(rawQuery.maxPagesPerTrack, 10) : null;

  const normalizedQuery = {
    roles: uniqueArray(roleFragments.map(f => f.token)),
    career: careerKey,
    companyScale: uniqueArray(scaleFragments.map(f => f.token)),
    employmentType: uniqueArray(empFragments.map(f => f.token)),
    locations: uniqueArray(locFragments.map(f => f.token)),
    remote,
    keywords,
    excludeKeywords,
    sites,
    ...(platformFilters ? { platformFilters } : {}),
    allowedJobCategories,
    ...(maxQueuedPerTrack ? { maxQueuedPerTrack } : {}),
    ...(maxPagesPerTrack ? { maxPagesPerTrack } : {})
  };

  return {
    normalizedQuery,
    roleFragments,
    careerKey,
    scaleFragments,
    empFragments,
    locFragments,
    platformFilters
  };
}

/**
 * 원본 탐색 조건 객체를 파싱·정규화하여 `normalizedQuery` 객체만 반환합니다.
 * @param {object} [rawQuery]
 * @param {object} [catalog]
 * @returns {object}
 */
function normalizeQuery(rawQuery = {}, catalog) {
  return parseAndResolveQuery(rawQuery, catalog).normalizedQuery;
}

/**
 * 정규화된 쿼리의 핵심 필터 조건을 정렬해 12자리 SHA-256 해시로 계산합니다.
 * 프로필 조건 변경 여부(체크포인트 초기화 판별)에 사용됩니다.
 * @param {object} normalizedQuery
 * @returns {string}
 */
function computeFilterHash(normalizedQuery) {
  const canonical = {
    roles: [...(normalizedQuery.roles || [])].sort(),
    career: normalizedQuery.career,
    companyScale: [...(normalizedQuery.companyScale || [])].sort(),
    employmentType: [...(normalizedQuery.employmentType || [])].sort(),
    locations: [...(normalizedQuery.locations || [])].sort(),
    remote: Boolean(normalizedQuery.remote),
    keywords: [...(normalizedQuery.keywords || [])].sort(),
    excludeKeywords: [...(normalizedQuery.excludeKeywords || [])].sort(),
    sites: [...(normalizedQuery.sites || [])].sort(),
    platformFilters: normalizedQuery.platformFilters || null
  };
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex').slice(0, 12);
}

/**
 * 파싱된 탐색 조건을 사람이 읽기 쉬운 한 줄 요약 문자열로 포맷합니다.
 * @param {object} parsed - `parseAndResolveQuery`의 반환 객체
 * @param {object} cat - 필터 카탈로그 객체
 * @returns {string}
 */
function formatQuerySummary(parsed, cat) {
  const q = parsed.normalizedQuery;
  const parts = [];
  if (parsed.roleFragments.length > 0) {
    parts.push(`직무: ${parsed.roleFragments.map(f => f.label).join('·')}`);
  } else if (q.platformFilters) {
    parts.push('직무: 플랫폼별 직접 조립');
  }
  parts.push(`경력: ${cat.career[q.career]?.label || q.career}`);
  if (parsed.scaleFragments.length > 0) {
    parts.push(`규모: ${parsed.scaleFragments.map(f => f.label).join('·')}`);
  } else {
    parts.push('규모: 무관');
  }
  if (parsed.empFragments.length > 0) {
    parts.push(`고용: ${parsed.empFragments.map(f => f.label).join('·')}`);
  }
  if (parsed.locFragments.length > 0) {
    parts.push(`지역: ${parsed.locFragments.map(f => f.label).join('·')}`);
  }
  if (q.remote) parts.push('재택가능');
  if (q.keywords.length > 0) parts.push(`키워드: ${q.keywords.join(', ')}`);
  if (q.excludeKeywords.length > 0) parts.push(`제외: ${q.excludeKeywords.join(', ')}`);
  return parts.join(' | ');
}

/**
 * 카탈로그 소분류 검색·열람 유틸리티
 */
function searchCatalog(options = {}) {
  const { site, section, keyword, catalogPath } = options;
  const cat = loadCatalog(catalogPath);
  const token = keyword ? normalizeLookupToken(keyword) : null;

  const filterEntries = (obj) => {
    if (!obj || typeof obj !== 'object') return {};
    if (!token) return obj;
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      const text = typeof v === 'string' ? v : JSON.stringify(v);
      if (normalizeLookupToken(k).includes(token) || normalizeLookupToken(text).includes(token)) {
        out[k] = v;
      }
    }
    return out;
  };

  if (site) {
    const platSite = cat.platforms?.[site];
    if (!platSite) {
      throw new Error(`[queryBuilder] 지원하지 않는 사이트입니다: '${site}' (허용: saramin, wanted, jobkorea)`);
    }
    if (section && platSite[section]) {
      return { [site]: { [section]: filterEntries(platSite[section]) } };
    }
    const res = {};
    for (const [sec, mapObj] of Object.entries(platSite)) {
      res[sec] = filterEntries(mapObj);
    }
    return { [site]: res };
  }

  return {
    concepts: {
      roles: Object.fromEntries(Object.entries(cat.roles || {}).map(([k, v]) => [k, v.label])),
      companyScale: Object.fromEntries(Object.entries(cat.companyScale || {}).map(([k, v]) => [k, v.label])),
      employmentType: Object.fromEntries(Object.entries(cat.employmentType || {}).map(([k, v]) => [k, v.label])),
      locations: Object.fromEntries(Object.entries(cat.locations || {}).map(([k, v]) => [k, v.label]))
    },
    platformSummary: {
      saramin: Object.fromEntries(Object.entries(cat.platforms?.saramin || {}).map(([k, v]) => [k, Object.keys(v).length])),
      wanted: Object.fromEntries(Object.entries(cat.platforms?.wanted || {}).map(([k, v]) => [k, Object.keys(v).length])),
      jobkorea: Object.fromEntries(Object.entries(cat.platforms?.jobkorea || {}).map(([k, v]) => [k, Object.keys(v).length]))
    }
  };
}

module.exports = {
  getKstIsoString,
  loadCatalog,
  loadBasePipelineConfig,
  normalizeLookupToken,
  uniqueArray,
  toStringArray,
  parseAndResolveQuery,
  normalizeQuery,
  computeFilterHash,
  formatQuerySummary,
  searchCatalog,
  DEFAULT_FILTERS_DIR,
  DEFAULT_CATALOG_PATH,
  DEFAULT_PIPELINE_CONFIG_PATH
};