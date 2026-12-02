const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const queryBuilder = require('../tools/queryBuilder');
const { step } = require('../tools/scanController');
const { submitReview } = require('../tools/reviewQueue');
const { runPublish } = require('../tools/publishRun');
const checkpointManager = require('../tools/checkpointManager');
const registry = require('../tools/registry');

const TEST_DIR = path.resolve(__dirname, 'scratch_test_query_builder');
const PROFILES_DIR = path.resolve(TEST_DIR, 'profiles');
const RUNS_DIR = path.resolve(TEST_DIR, 'runs');
const GLOBAL_CP_DIR = path.resolve(TEST_DIR, 'global_checkpoints');
const GLOBAL_REGISTRY_PATH = path.resolve(TEST_DIR, 'global_registry.json');
const CACHE_PATH = path.resolve(TEST_DIR, 'notion_jobs.json');

function cleanup() {
  registry.resetInMemory();
  if (fs.existsSync(TEST_DIR)) {
    fs.rmSync(TEST_DIR, { recursive: true, force: true });
  }
}

describe('queryBuilder 및 명명된 프로필(ID + 이름) 통합 테스트', () => {
  beforeEach(() => {
    cleanup();
    fs.mkdirSync(PROFILES_DIR, { recursive: true });
    fs.mkdirSync(RUNS_DIR, { recursive: true });
    fs.mkdirSync(GLOBAL_CP_DIR, { recursive: true });
  });

  afterEach(() => {
    cleanup();
  });

  test('1. 한글 별칭 쿼리 해석 및 3대 플랫폼 URL/UI 셀렉터/원티드 기업규모 정책 검증', () => {
    const plan = queryBuilder.buildPlanFromQuery({
      roles: ['프론트엔드', '웹개발'],
      career: '신입',
      companyScale: ['대기업'],
      employmentType: ['정규직', '인턴'],
      locations: ['판교', '강남'],
      keywords: ['React']
    });

    assert.deepEqual(plan.query.roles, ['frontend', 'web']);
    assert.equal(plan.query.career, 'entry');
    assert.deepEqual(plan.query.companyScale, ['large']);
    assert.deepEqual(plan.query.employmentType, ['regular', 'intern']);
    assert.deepEqual(plan.query.locations, ['pangyo', 'gangnam']);

    // 사람인: 모든 필터가 URL 파라미터로 조립됨
    const saraminUrl = decodeURIComponent(plan.targets.saramin.url);
    assert.ok(saraminUrl.includes('cat_kewd=92,87'));
    assert.ok(saraminUrl.includes('exp_cd=1'));
    assert.ok(saraminUrl.includes('company_type=scale001,scale002'));
    assert.ok(saraminUrl.includes('job_type=1,4'));
    assert.ok(saraminUrl.includes('loc_cd=102190,102200,101010,101150'));
    assert.ok(saraminUrl.includes('searchword=React'));

    // 원티드: 기업규모(tags/user_tags) 및 키워드가 URL 필터에서 제외되고 직무·경력·지역·고용형태만 반영됨
    const wantedUrl = decodeURIComponent(plan.targets.wanted.url);
    assert.ok(wantedUrl.includes('/wdlist/518?'));
    assert.ok(wantedUrl.includes('selected=669'));
    assert.ok(wantedUrl.includes('selected=873'));
    assert.ok(wantedUrl.includes('years=0'));
    assert.ok(wantedUrl.includes('locations=gyeonggi.seongnam-si'));
    assert.ok(wantedUrl.includes('locations=seoul.gangnam-gu'));
    assert.ok(!wantedUrl.includes('tags=10675'));
    assert.ok(!wantedUrl.includes('React'));

    // 동적 심사 기준: 기업규모 파악 불가 시 pass 정책 포함 확인
    assert.equal(plan.reviewCriteria.companyScale.enforced, true);
    assert.equal(plan.reviewCriteria.companyScale.unknownScalePolicy, 'pass');

    // 잡코리아: 고정 DOM ID 포함 확인
    const jkSteps = plan.targets.jobkorea.uiSteps;
    assert.deepEqual(jkSteps.duties.map(d => d.id), ['duty_step2_1000230', 'duty_step2_1000231']);
    assert.deepEqual(jkSteps.companyTypes.map(c => c.id), ['cotype1', 'cotype2', 'cotype3']);
    assert.equal(jkSteps.includeKeyword, 'React');
  });

  test('2. 동명 프로필 생성 시 고유 ID(p-001, p-002) 부여 및 중복 이름 조회 시 AMBIGUOUS_PROFILE_NAME 처리', () => {
    const p1 = queryBuilder.createProfile({
      name: '프론트엔드 신입 조사',
      query: { roles: ['frontend'], career: 'entry', companyScale: ['large'] },
      profilesDir: PROFILES_DIR
    });
    const p2 = queryBuilder.createProfile({
      name: '프론트엔드 신입 조사',
      query: { roles: ['frontend'], career: 'entry', locations: ['pangyo'] },
      profilesDir: PROFILES_DIR
    });

    assert.equal(p1.id, 'p-001');
    assert.equal(p2.id, 'p-002');
    assert.notEqual(p1.dirName, p2.dirName);

    // 이름으로만 조회 시 모호성 에러 발생 및 후보 반환
    assert.throws(
      () => queryBuilder.resolveProfile({ name: '프론트엔드 신입 조사', profilesDir: PROFILES_DIR }),
      (err) => {
        assert.equal(err.code, 'AMBIGUOUS_PROFILE_NAME');
        assert.equal(err.candidates.length, 2);
        return true;
      }
    );

    // ID로 조회 시 정확히 원하는 프로필 반환
    const resolved1 = queryBuilder.resolveProfile({ id: 'p-001', profilesDir: PROFILES_DIR });
    assert.equal(resolved1.profile.id, 'p-001');
    assert.deepEqual(resolved1.profile.query.companyScale, ['large']);

    const resolved2 = queryBuilder.resolveProfile({ id: 'p-002', profilesDir: PROFILES_DIR });
    assert.equal(resolved2.profile.id, 'p-002');
    assert.deepEqual(resolved2.profile.query.locations, ['pangyo']);
  });

  test('3. 프로필 격리 실행(기존 레지스트리 무오염 · 노션 중복만 스킵) 및 2차 재실행 시 체크포인트 구간 스킵 재활용', async () => {
    // 사전 준비: 전역 레지스트리에 saramin:9002 가 기존 트랙2에서 BACKEND_ONLY_TRACK2 로 탈락해 있다고 가정
    fs.writeFileSync(GLOBAL_REGISTRY_PATH, JSON.stringify({
      'saramin:9002': {
        jobKey: 'saramin:9002',
        verdict: 'rejected',
        site: 'saramin',
        track: 'track2',
        reasonCode: 'BACKEND_ONLY_TRACK2',
        updatedAt: '2026-12-01T10:00:00+09:00'
      }
    }, null, 2), 'utf8');
    const globalRegBefore = fs.readFileSync(GLOBAL_REGISTRY_PATH, 'utf8');

    // 노션 DB 캐시에는 saramin:9003 이 이미 등록('미지원')되어 있다고 가정
    const notionMockData = [
      {
        pageId: 'notion-page-9003',
        jobKey: 'saramin:9003',
        url: 'https://www.saramin.co.kr/zf_user/jobs/relay/view?rec_idx=9003',
        normalizedUrl: 'https://www.saramin.co.kr/zf_user/jobs/relay/view?rec_idx=9003',
        company: '기등록컴퍼니',
        companyKey: '기등록컴퍼니',
        position: '백엔드 개발자',
        titleKey: '백엔드개발자',
        status: '미지원'
      }
    ];
    fs.writeFileSync(CACHE_PATH, JSON.stringify(notionMockData, null, 2), 'utf8');

    // 프로필 생성: 백엔드 신입 대기업 조사 (p-001)
    const prof = queryBuilder.createProfile({
      name: '백엔드 대기업 조사',
      query: { roles: ['backend'], career: 'entry', companyScale: ['large'], sites: ['saramin'] },
      profilesDir: PROFILES_DIR
    });
    assert.equal(prof.id, 'p-001');

    // --- [1차 실행] ---
    const run1 = 'custom-20261201-2300';
    const bound1 = queryBuilder.initRunFromProfile({
      id: 'p-001',
      runId: run1,
      profilesDir: PROFILES_DIR,
      runsDir: RUNS_DIR,
      maxQueuedPerTrack: 2
    });

    // 테스트용 노션 캐시 경로 주입
    const customCfg1 = JSON.parse(fs.readFileSync(bound1.pipelineCustomPath, 'utf8'));
    customCfg1.cachePath = CACHE_PATH;
    fs.writeFileSync(bound1.pipelineCustomPath, JSON.stringify(customCfg1, null, 2), 'utf8');

    // 페이지 1 입력: 9003(노션 기등록 -> 스킵되어야 함), 9002(전역 레지스트리 탈락건이지만 프로필 격리이므로 큐에 적재되어야 함!), 9001(신규 -> 적재 -> maxQueuedPerTrack=2 도달로 STOP)
    const rawPage1Path = path.resolve(TEST_DIR, 'raw_run1_p1.json');
    fs.writeFileSync(rawPage1Path, JSON.stringify({
      appliedFilters: ['cat_kewd=84', 'exp_cd=1', 'company_type=scale001,scale002', 'sort=RD'],
      items: [
        { id: '9003', url: 'https://www.saramin.co.kr/zf_user/jobs/relay/view?rec_idx=9003', title: '백엔드 개발자', company: '기등록컴퍼니', career: '신입' },
        { id: '9002', url: 'https://www.saramin.co.kr/zf_user/jobs/relay/view?rec_idx=9002', title: '서버 백엔드 신입', company: '에이그룹', career: '신입' },
        { id: '9001', url: 'https://www.saramin.co.kr/zf_user/jobs/relay/view?rec_idx=9001', title: '백엔드 엔지니어', company: '미상테크', career: '신입' }
      ]
    }, null, 2), 'utf8');

    const stepRes1 = step({
      runId: run1,
      site: 'saramin',
      track: 'custom',
      page: 1,
      inputPath: rawPage1Path,
      runsDir: RUNS_DIR
    });

    assert.equal(stepRes1.action, 'STOP');
    assert.equal(stepRes1.reason, 'LIMIT_QUEUED');
    assert.equal(stepRes1.counters.dupSkipped, 1); // 노션 기등록 9003만 스킵!
    assert.equal(stepRes1.counters.queued, 2);     // 9002, 9001 둘 다 적재!

    // 심사 제출: 9002는 탈락(CUSTOM_CRITERIA_MISMATCH), 9001은 기업규모 파악 불가(companyScale: null)지만 정책 1에 따라 pass!
    const reviewInputPath = path.resolve(TEST_DIR, 'reviews_run1.json');
    fs.writeFileSync(reviewInputPath, JSON.stringify([
      {
        jobKey: 'saramin:9002',
        site: 'saramin',
        track: 'custom',
        verdict: 'reject',
        reasonCode: 'CUSTOM_CRITERIA_MISMATCH',
        reason: '기술스택 조건 불일치'
      },
      {
        jobKey: 'saramin:9001',
        site: 'saramin',
        track: 'custom',
        verdict: 'pass',
        reasonCode: null,
        reason: null,
        job: {
          company: '미상테크',
          position: '백엔드 엔지니어',
          rawTitle: '백엔드 엔지니어',
          url: 'https://www.saramin.co.kr/zf_user/jobs/relay/view?rec_idx=9001',
          jobKey: 'saramin:9001',
          jobCategory: '백엔드',
          experienceLevel: '신입',
          employmentType: '정규직',
          companyScale: null,
          industry: 'IT/소프트웨어',
          summary: '• [지원 적합도]: 신입 백엔드 적합\n• [핵심 업무]: 서버 API 개발\n• [어필 포인트]: 대용량 트래픽 경험'
        }
      }
    ], null, 2), 'utf8');

    const subRes = submitReview({
      runId: run1,
      inputPath: reviewInputPath,
      runsDir: RUNS_DIR
    });
    assert.equal(subRes.successCount, 2);
    assert.equal(subRes.failedItems.length, 0);

    // 발행 실행 (mock publisher & fetcher)
    const pubRes = await runPublish({
      runId: run1,
      runsDir: RUNS_DIR,
      cachePath: CACHE_PATH,
      sleepMs: 0,
      customFetcher: async () => notionMockData,
      customPublisher: async (job) => ({ pageId: `notion-${job.jobKey}`, notionUrl: 'https://notion.so/mock' })
    });
    assert.equal(pubRes.published, 1);
    assert.equal(pubRes.summary.profileId, 'p-001');
    assert.equal(pubRes.summary.profileName, '백엔드 대기업 조사');

    // 체크포인트 커밋 -> 전역 CP_DIR 이 아닌 p-001 전용 checkpoints/ 에 저장되어야 함!
    const commitRes = checkpointManager.commitRun(run1, RUNS_DIR, undefined);
    assert.deepEqual(commitRes.committed, ['saramin_custom']);

    // 전역 레지스트리 및 전역 체크포인트 무오염 검증
    assert.equal(fs.readFileSync(GLOBAL_REGISTRY_PATH, 'utf8'), globalRegBefore);
    assert.equal(fs.readdirSync(GLOBAL_CP_DIR).length, 0);

    // p-001 전용 체크포인트 및 레지스트리 생성 확인
    const p1Resolved = queryBuilder.resolveProfile({ id: 'p-001', profilesDir: PROFILES_DIR });
    assert.ok(fs.existsSync(path.resolve(p1Resolved.checkpointsDir, 'saramin', 'custom.json')));
    const p1Reg = JSON.parse(fs.readFileSync(p1Resolved.registryPath, 'utf8'));
    assert.equal(p1Reg['saramin:9002'].verdict, 'rejected');
    assert.equal(p1Reg['saramin:9001'].verdict, 'published');

    // --- [2차 재실행: 체크포인트 구간 스킵 작동 검증] ---
    const run2 = 'custom-20261202-0900';
    const bound2 = queryBuilder.initRunFromProfile({
      id: 'p-001',
      runId: run2,
      profilesDir: PROFILES_DIR,
      runsDir: RUNS_DIR,
      maxQueuedPerTrack: 1
    });
    const customCfg2 = JSON.parse(fs.readFileSync(bound2.pipelineCustomPath, 'utf8'));
    customCfg2.cachePath = CACHE_PATH;
    fs.writeFileSync(bound2.pipelineCustomPath, JSON.stringify(customCfg2, null, 2), 'utf8');

    // 9005(신규 1건) + 9003, 9002, 9001(이전 실행 COVERED 구간!)
    const rawPage2Path = path.resolve(TEST_DIR, 'raw_run2_p1.json');
    fs.writeFileSync(rawPage2Path, JSON.stringify({
      appliedFilters: ['cat_kewd=84', 'exp_cd=1', 'company_type=scale001,scale002', 'sort=RD'],
      items: [
        { id: '9003', url: 'https://www.saramin.co.kr/zf_user/jobs/relay/view?rec_idx=9003', title: '백엔드 개발자', company: '기등록컴퍼니', career: '신입' },
        { id: '9002', url: 'https://www.saramin.co.kr/zf_user/jobs/relay/view?rec_idx=9002', title: '서버 백엔드 신입', company: '에이그룹', career: '신입' },
        { id: '9001', url: 'https://www.saramin.co.kr/zf_user/jobs/relay/view?rec_idx=9001', title: '백엔드 엔지니어', company: '미상테크', career: '신입' },
        { id: '8999', url: 'https://www.saramin.co.kr/zf_user/jobs/relay/view?rec_idx=8999', title: '신규 과거 미탐색 백엔드', company: '뉴대기업', career: '신입' }
      ]
    }, null, 2), 'utf8');

    const stepRes2 = step({
      runId: run2,
      site: 'saramin',
      track: 'custom',
      page: 1,
      inputPath: rawPage2Path,
      runsDir: RUNS_DIR
    });

    // 9003, 9002, 9001 은 모두 p-001의 체크포인트 COVERED로 스킵되고 8999만 큐에 적재됨!
    assert.equal(stepRes2.counters.coveredSkipped, 3);
    assert.equal(stepRes2.counters.queued, 1);

    // --- [조건 수정 시 체크포인트 초기화 안전장치 검증] ---
    const updRes = queryBuilder.updateProfile({
      id: 'p-001',
      query: { roles: ['backend', 'devops_cloud'], career: 'entry', companyScale: ['large'], sites: ['saramin'] },
      profilesDir: PROFILES_DIR
    });
    assert.equal(updRes.checkpointsReset, true);
    assert.equal(fs.existsSync(path.resolve(p1Resolved.checkpointsDir, 'saramin', 'custom.json')), false);
  });

  test('4. IT개발·데이터 전체(it_all) 지정 시 사람인 cat_mcls=2, 원티드 518 전체, 잡코리아 26개 소분류 전체 조립 검증', () => {
    const plan = queryBuilder.buildPlanFromQuery({
      roles: ['IT개발·데이터 전체'],
      career: '신입'
    });

    const saraminUrl = decodeURIComponent(plan.targets.saramin.url);
    assert.ok(saraminUrl.includes('cat_mcls=2'));
    assert.ok(!saraminUrl.includes('cat_kewd='));
    assert.ok(plan.targets.saramin.expectedFilters.includes('cat_mcls=2'));

    const wantedUrl = decodeURIComponent(plan.targets.wanted.url);
    assert.ok(wantedUrl.includes('/wdlist/518?'));
    assert.ok(!wantedUrl.includes('selected='));

    assert.equal(plan.targets.jobkorea.uiSteps.duties.length, 26);
  });

  test('5. 사이트 고유 소분류 라벨(직무·기업형태·세부 시군구) 및 platformFilters 조립식 결합 검증', () => {
    const plan = queryBuilder.buildPlanFromQuery({
      roles: ['자바 개발자', '프롬프트엔지니어', '보안관제'],
      career: 'entry',
      companyScale: ['코스닥', '강소기업'],
      locations: ['용인시 수지구', '영등포구'],
      saramin: {
        cat_kewd: ['SpringBoot', 'AWS']
      },
      jobkorea: {
        edus: ['학력무관']
      }
    });

    // 사람인: 보안관제(2239) + SpringBoot(292) + AWS(201), 코스닥(kosdaq), 용인시 수지구(102420) + 영등포구(101200)
    const saraminUrl = decodeURIComponent(plan.targets.saramin.url);
    assert.ok(saraminUrl.includes('cat_kewd=2239,292,201'));
    assert.ok(saraminUrl.includes('company_type=kosdaq'));
    assert.ok(saraminUrl.includes('loc_cd=102420,101200'));

    // 원티드: 자바 개발자(660), 용인시(gyeonggi.yongin-si) + 영등포구(seoul.yeongdeungpo-gu)
    const wantedUrl = decodeURIComponent(plan.targets.wanted.url);
    assert.ok(wantedUrl.includes('selected=660'));
    assert.ok(wantedUrl.includes('locations=gyeonggi.yongin-si'));
    assert.ok(wantedUrl.includes('locations=seoul.yeongdeungpo-gu'));

    // 잡코리아: 프롬프트엔지니어(duty_step2_1000420), 코스닥상장(cotype12) + 강소기업(cotype5), 학력무관(edu0), 수지구(B311) + 영등포구(I200)
    const jk = plan.targets.jobkorea.uiSteps;
    assert.ok(jk.duties.some(d => d.id === 'duty_step2_1000420'));
    assert.deepEqual(jk.companyTypes.map(c => c.id), ['cotype12', 'cotype5']);
    assert.deepEqual(jk.edus.map(e => e.id), ['edu0']);
    assert.deepEqual(jk.locations.map(l => l.districtValue), ['B311', 'I200']);
  });
});
