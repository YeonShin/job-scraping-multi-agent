const {
  loadCatalog,
  uniqueArray,
  parseAndResolveQuery,
  computeFilterHash,
  formatQuerySummary
} = require('./filterResolver');

/**
 * 사람인 조립식 URL 생성 (cat_mcls 대분류 및 모든 cat_kewd / company_type / job_type / loc_mcd / loc_cd 지원)
 */
function buildSaraminTarget(parsed, cat) {
  const q = parsed.normalizedQuery;
  const pf = parsed.platformFilters?.saramin || {};
  const ep = cat.endpoints.saramin;

  const catMcls = uniqueArray([
    ...parsed.roleFragments.flatMap(f => f.saramin.cat_mcls || []),
    ...(pf.cat_mcls || [])
  ]);
  const catKewds = uniqueArray([
    ...parsed.roleFragments.flatMap(f => f.saramin.cat_kewd || []),
    ...(pf.cat_kewd || [])
  ]);
  const careerParams = uniqueArray(cat.career[q.career]?.saramin || ['exp_cd=1']);
  const scaleCodes = uniqueArray([
    ...parsed.scaleFragments.flatMap(f => f.saramin || []),
    ...(pf.company_type || [])
  ]);
  const jobTypes = uniqueArray([
    ...parsed.empFragments.flatMap(f => f.saramin || []),
    ...(pf.job_type || [])
  ]);
  const locMcds = uniqueArray([
    ...parsed.locFragments.flatMap(f => f.saramin.loc_mcd || []),
    ...(pf.loc_mcd || [])
  ]);
  const locCds = uniqueArray([
    ...parsed.locFragments.flatMap(f => f.saramin.loc_cd || []),
    ...(pf.loc_cd || [])
  ]);
  const workdays = uniqueArray(pf.workday || []);

  const queryParts = [];
  const expectedFilters = [];

  if (catMcls.length > 0) {
    const rawVal = catMcls.join(',');
    queryParts.push(`cat_mcls=${encodeURIComponent(rawVal)}`);
    expectedFilters.push(`cat_mcls=${rawVal}`);
  }

  if (catKewds.length > 0) {
    const rawVal = catKewds.join(',');
    queryParts.push(`cat_kewd=${encodeURIComponent(rawVal)}`);
    expectedFilters.push(`cat_kewd=${rawVal}`);
  }

  for (const cp of careerParams) {
    const [k, v] = cp.split('=');
    queryParts.push(`${k}=${encodeURIComponent(v)}`);
    expectedFilters.push(cp);
  }

  if (scaleCodes.length > 0) {
    const rawVal = scaleCodes.join(',');
    queryParts.push(`company_type=${encodeURIComponent(rawVal)}`);
    expectedFilters.push(`company_type=${rawVal}`);
  }

  if (jobTypes.length > 0) {
    const rawVal = jobTypes.join(',');
    queryParts.push(`job_type=${encodeURIComponent(rawVal)}`);
    expectedFilters.push(`job_type=${rawVal}`);
  }

  if (locMcds.length > 0) {
    const rawVal = locMcds.join(',');
    queryParts.push(`loc_mcd=${encodeURIComponent(rawVal)}`);
    expectedFilters.push(`loc_mcd=${rawVal}`);
  }

  if (locCds.length > 0) {
    const rawVal = locCds.join(',');
    queryParts.push(`loc_cd=${encodeURIComponent(rawVal)}`);
    expectedFilters.push(`loc_cd=${rawVal}`);
  }

  if (workdays.length > 0) {
    const rawVal = workdays.join(',');
    queryParts.push(`workday=${encodeURIComponent(rawVal)}`);
    expectedFilters.push(`workday=${rawVal}`);
  }

  if (q.remote && cat.remote?.saramin) {
    queryParts.push(cat.remote.saramin);
    expectedFilters.push(cat.remote.saramin);
  }

  if (q.keywords.length > 0) {
    const kw = q.keywords.join(' ');
    queryParts.push(`searchword=${encodeURIComponent(kw)}`);
    expectedFilters.push(`searchword=${kw}`);
  }

  if (q.excludeKeywords.length > 0) {
    const ex = q.excludeKeywords.join(',');
    queryParts.push(`exc_keyword=${encodeURIComponent(ex)}`);
    expectedFilters.push(`exc_keyword=${ex}`);
  }

  for (const dp of ep.defaultParams) {
    queryParts.push(dp);
    if (dp.startsWith('sort=')) {
      expectedFilters.push(dp);
    }
  }

  return {
    site: 'saramin',
    track: 'custom',
    mode: 'url',
    url: `${ep.baseUrl}?${queryParts.join('&')}`,
    expectedFilters
  };
}

/**
 * 원티드 조립식 URL 생성 (기업규모는 URL 필터에서 제외하고 심사 단계로 위임하되, 직접 user_tags 조립은 허용)
 */
function buildWantedTarget(parsed, cat) {
  const q = parsed.normalizedQuery;
  const pf = parsed.platformFilters?.wanted || {};
  const ep = cat.endpoints.wanted;

  const categoryId =
    pf.categoryId ||
    parsed.roleFragments.map(f => f.wanted.categoryId).find(Boolean) ||
    ep.defaultCategoryId;

  const hasWildcard = parsed.roleFragments.some(f => f.wanted.wildcardCategory);
  const selectedIds = hasWildcard && (!pf.selected || pf.selected.length === 0)
    ? []
    : uniqueArray([
        ...parsed.roleFragments.flatMap(f => f.wanted.selected || []),
        ...(pf.selected || [])
      ]);

  const careerParams = uniqueArray(cat.career[q.career]?.wanted || ['years=0']);
  const empTypes = uniqueArray([
    ...parsed.empFragments.flatMap(f => f.wanted || []),
    ...(pf.employment_types || [])
  ]);
  const altApplyTypes = uniqueArray([
    ...parsed.empFragments.flatMap(f => f.wantedAltApply || []),
    ...(pf.additional_apply_types || [])
  ]);

  const combinedLocs = uniqueArray([
    ...parsed.locFragments.flatMap(f => f.wanted || []),
    ...(pf.locations || [])
  ]);
  const locs = combinedLocs.length > 0 ? combinedLocs : ['all'];

  const userTags = uniqueArray([
    ...(q.remote && Array.isArray(cat.remote?.wantedUserTags) ? cat.remote.wantedUserTags : []),
    ...(pf.user_tags || [])
  ]);

  const queryParts = [...ep.defaultParams];
  const expectedFilters = ['job_sort=job.latest_order'];

  for (const cp of careerParams) {
    queryParts.push(cp);
    expectedFilters.push(cp);
  }
  for (const loc of locs) {
    queryParts.push(`locations=${encodeURIComponent(loc)}`);
    expectedFilters.push(`locations=${loc}`);
  }
  for (const sel of selectedIds) {
    queryParts.push(`selected=${encodeURIComponent(sel)}`);
    expectedFilters.push(`selected=${sel}`);
  }
  for (const emp of empTypes) {
    queryParts.push(`employment_types=${encodeURIComponent(emp)}`);
    expectedFilters.push(`employment_types=${emp}`);
  }
  for (const alt of altApplyTypes) {
    queryParts.push(`additional_apply_types=${encodeURIComponent(alt)}`);
    expectedFilters.push(`additional_apply_types=${alt}`);
  }
  for (const tag of userTags) {
    queryParts.push(`user_tags=${encodeURIComponent(tag)}`);
    expectedFilters.push(`user_tags=${tag}`);
  }

  const baseUrl = ep.baseUrlTemplate.replace('{categoryId}', categoryId);

  return {
    site: 'wanted',
    track: 'custom',
    mode: 'url',
    url: `${baseUrl}?${queryParts.join('&')}`,
    expectedFilters,
    notes: [
      ...(parsed.scaleFragments.length > 0
        ? ['원티드는 기업규모 URL 필터를 적용하지 않고 수집하며, 심사 단계(job-reviewer)에서 기업규모를 판정합니다 (파악 불가 시 합격 처리).']
        : []),
      ...(q.keywords.length > 0
        ? ['원티드 비로그인 환경에서는 기술스택/검색어 모달을 사용하지 않고 본문 심사 단계에서 키워드를 검증합니다.']
        : [])
    ]
  };
}

/**
 * 잡코리아 조립식 UI 클릭 지시서 생성
 */
function buildJobkoreaTarget(parsed, cat) {
  const q = parsed.normalizedQuery;
  const pf = parsed.platformFilters?.jobkorea || {};
  const ep = cat.endpoints.jobkorea;

  const dedupByKey = (items, keyField = 'id') => {
    const map = new Map();
    for (const item of items) {
      if (item && item[keyField] && !map.has(item[keyField])) {
        map.set(item[keyField], item);
      }
    }
    return Array.from(map.values());
  };

  const duties = dedupByKey([
    ...parsed.roleFragments.flatMap(f => f.jobkorea || []),
    ...(pf.duties || [])
  ], 'id');

  const careers = dedupByKey(
    pf.careers && pf.careers.length > 0
      ? pf.careers
      : (cat.career[q.career]?.jobkorea || []),
    'id'
  );

  const companyTypes = dedupByKey([
    ...parsed.scaleFragments.flatMap(f => f.jobkorea || []),
    ...(pf.companyTypes || [])
  ], 'id');

  const jobTypes = dedupByKey([
    ...parsed.empFragments.flatMap(f => f.jobkorea || []),
    ...(pf.jobTypes || [])
  ], 'id');

  const edus = dedupByKey(pf.edus || [], 'id');

  const locations = dedupByKey([
    ...parsed.locFragments.flatMap(f => f.jobkorea || []),
    ...(pf.districts || [])
  ], 'districtValue');

  const expectedLabels = uniqueArray([
    ...duties.map(d => d.label),
    ...careers.map(c => c.label),
    ...companyTypes.map(c => c.label),
    ...jobTypes.map(j => j.label),
    ...edus.map(e => e.label),
    ...locations.map(l => l.label)
  ]);

  return {
    site: 'jobkorea',
    track: 'custom',
    mode: 'ui_click',
    url: ep.baseUrl,
    uiSteps: {
      duties,
      careers,
      companyTypes,
      jobTypes,
      ...(edus.length > 0 ? { edus } : {}),
      locations,
      includeKeyword: q.keywords.length > 0 ? q.keywords.join(' ') : null,
      excludeKeyword: q.excludeKeywords.length > 0 ? q.excludeKeywords.join(',') : null,
      searchButtonSelector: ep.searchButtonSelector,
      sortSelector: ep.sortSelector,
      sortValue: ep.sortValue,
      sortLabel: ep.sortLabel
    },
    expectedFilters: expectedLabels
  };
}

/**
 * 정규화된 쿼리 및 파편을 바탕으로 `job-reviewer`가 사용할 동적 심사 기준(`reviewCriteria`)을 생성합니다.
 * @param {object} parsed - `parseAndResolveQuery`의 반환 객체
 * @param {object} cat - 필터 카탈로그 객체
 * @returns {object}
 */
function buildReviewCriteria(parsed, cat) {
  const q = parsed.normalizedQuery;
  const careerSpec = cat.career[q.career];
  const hasWildcardAll = parsed.roleFragments.some(f => f.isWildcardAll);
  const includesPublisher = parsed.roleFragments.some(f => f.isPublisher);

  return {
    summary: formatQuerySummary(parsed, cat),
    excludePublisher: !includesPublisher,
    roles: {
      enforced: !hasWildcardAll && parsed.roleFragments.length > 0,
      targets: parsed.roleFragments.map(f => ({
        key: f.token,
        label: f.label,
        defaultJobCategory: f.defaultJobCategory
      })),
      recommendedCategories: uniqueArray([
        ...parsed.roleFragments.map(f => f.defaultJobCategory),
        ...(q.allowedJobCategories || [])
      ])
    },
    career: {
      key: q.career,
      label: careerSpec?.label || q.career,
      rejectMinExperience: careerSpec?.rejectMinExperience !== false,
      maxExperienceYears: careerSpec?.maxExperienceYears || 0,
      allowedNotionLevels: careerSpec?.allowedNotionLevels || ['신입', '경력무관', '신입/경력']
    },
    companyScale: {
      enforced: parsed.scaleFragments.length > 0,
      targets: parsed.scaleFragments.map(s => s.label),
      allowedNotionScales: uniqueArray(parsed.scaleFragments.flatMap(s => s.notionScales || [])),
      unknownScalePolicy: 'pass',
      unknownScaleRule: '공고 본문이나 기업 표기만으로 기업규모를 명확히 알 수 없는 경우(특히 원티드 등)에는 탈락시키지 않고 합격(verdict: "pass", companyScale: null) 처리합니다. 명백히 대상 기업규모가 아닌 것으로 확인될 때만 COMPANY_SCALE_MISMATCH로 탈락시킵니다.'
    },
    employmentType: {
      enforced: parsed.empFragments.length > 0,
      targets: parsed.empFragments.map(e => e.label),
      allowedNotionTypes: uniqueArray(parsed.empFragments.flatMap(e => e.notionTypes || []))
    },
    locations: {
      enforced: parsed.locFragments.length > 0,
      targets: parsed.locFragments.map(l => l.label)
    },
    remoteOnly: Boolean(q.remote),
    requiredKeywords: q.keywords,
    excludedKeywords: q.excludeKeywords
  };
}

/**
 * 쿼리로부터 3대 플랫폼 조립식 실행 계획 생성
 */
function buildPlanFromQuery(rawQuery, options = {}) {
  const cat = loadCatalog(options.catalogPath);
  const parsed = parseAndResolveQuery(rawQuery, cat);
  const q = parsed.normalizedQuery;
  const filterHash = computeFilterHash(q);
  const querySummary = formatQuerySummary(parsed, cat);

  const targets = {};
  if (q.sites.includes('saramin')) targets.saramin = buildSaraminTarget(parsed, cat);
  if (q.sites.includes('jobkorea')) targets.jobkorea = buildJobkoreaTarget(parsed, cat);
  if (q.sites.includes('wanted')) targets.wanted = buildWantedTarget(parsed, cat);

  const reviewCriteria = buildReviewCriteria(parsed, cat);

  return {
    query: q,
    querySummary,
    filterHash,
    targets,
    reviewCriteria
  };
}

module.exports = {
  buildSaraminTarget,
  buildWantedTarget,
  buildJobkoreaTarget,
  buildReviewCriteria,
  buildPlanFromQuery
};
