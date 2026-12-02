const fs = require('fs');
const path = require('path');

const filterResolver = require('./filterResolver');
const platformPlanBuilder = require('./platformPlanBuilder');
const profileManager = require('./profileManager');

/**
 * CLI `--query` 인자를 파싱합니다. JSON 파일 경로이면 파일을 읽어 파싱하고,
 * 그렇지 않으면 JSON 문자열로 직접 파싱합니다.
 * @param {string} queryArg - JSON 문자열 또는 파일 경로
 * @returns {object}
 */
function parseQueryArg(queryArg) {
  if (!queryArg) {
    throw new Error('[queryBuilder] --query <JSON문자열 또는 JSON파일경로> 인자가 필요합니다.');
  }
  const trimmed = String(queryArg).trim();
  if (!trimmed.startsWith('{') && fs.existsSync(path.resolve(trimmed))) {
    return JSON.parse(fs.readFileSync(path.resolve(trimmed), 'utf8'));
  }
  return JSON.parse(trimmed);
}

// ---------------------------------------------------------------------------
// CLI 지원
// ---------------------------------------------------------------------------
if (require.main === module) {
  const args = process.argv.slice(2);
  const command = args[0];

  const opts = {};
  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--id') opts.id = args[++i];
    else if (args[i] === '--name' || args[i] === '--profile') opts.name = args[++i];
    else if (args[i] === '--run') opts.runId = args[++i];
    else if (args[i] === '--query') opts.queryArg = args[++i];
    else if (args[i] === '--site') opts.site = args[++i];
    else if (args[i] === '--section') opts.section = args[++i];
    else if (args[i] === '--search') opts.search = args[++i];
    else if (args[i] === '--profilesDir') opts.profilesDir = args[++i];
    else if (args[i] === '--runsDir') opts.runsDir = args[++i];
    else if (args[i] === '--max-queued') opts.maxQueuedPerTrack = parseInt(args[++i], 10);
    else if (args[i] === '--max-pages') opts.maxPagesPerTrack = parseInt(args[++i], 10);
  }

  try {
    if (command === 'create') {
      const query = parseQueryArg(opts.queryArg);
      const profile = profileManager.createProfile({
        name: opts.name,
        id: opts.id,
        query,
        profilesDir: opts.profilesDir
      });
      let runBinding = null;
      if (opts.runId) {
        runBinding = profileManager.initRunFromProfile({
          id: profile.id,
          runId: opts.runId,
          profilesDir: opts.profilesDir,
          runsDir: opts.runsDir,
          maxQueuedPerTrack: opts.maxQueuedPerTrack,
          maxPagesPerTrack: opts.maxPagesPerTrack
        });
      }
      console.log(JSON.stringify({
        profile: {
          id: profile.id,
          name: profile.name,
          dirName: profile.dirName,
          querySummary: profile.querySummary,
          filterHash: profile.filterHash
        },
        ...(runBinding ? { runId: runBinding.runId, customPlanPath: runBinding.customPlanPath } : {})
      }, null, 2));
    } else if (command === 'init-run') {
      const res = profileManager.initRunFromProfile({
        id: opts.id,
        name: opts.name,
        runId: opts.runId,
        profilesDir: opts.profilesDir,
        runsDir: opts.runsDir,
        maxQueuedPerTrack: opts.maxQueuedPerTrack,
        maxPagesPerTrack: opts.maxPagesPerTrack
      });
      console.log(JSON.stringify({
        runId: res.runId,
        profileId: res.customPlan.profileId,
        profileName: res.customPlan.profileName,
        querySummary: res.customPlan.querySummary,
        customPlanPath: res.customPlanPath,
        pipelineCustomPath: res.pipelineCustomPath,
        sites: Object.keys(res.customPlan.targets)
      }, null, 2));
    } else if (command === 'update') {
      const query = opts.queryArg ? parseQueryArg(opts.queryArg) : null;
      const res = profileManager.updateProfile({
        id: opts.id,
        name: opts.name,
        query,
        profilesDir: opts.profilesDir
      });
      console.log(JSON.stringify({
        id: res.profile.id,
        name: res.profile.name,
        querySummary: res.profile.querySummary,
        checkpointsReset: res.checkpointsReset
      }, null, 2));
    } else if (command === 'ephemeral') {
      const query = parseQueryArg(opts.queryArg);
      const res = profileManager.initEphemeralRun({
        runId: opts.runId,
        name: opts.name || '일회성 맞춤 조사',
        query,
        runsDir: opts.runsDir,
        maxQueuedPerTrack: opts.maxQueuedPerTrack,
        maxPagesPerTrack: opts.maxPagesPerTrack
      });
      console.log(JSON.stringify({
        runId: res.runId,
        ephemeral: true,
        querySummary: res.customPlan.querySummary,
        customPlanPath: res.customPlanPath,
        sites: Object.keys(res.customPlan.targets)
      }, null, 2));
    } else if (command === 'preview') {
      const query = parseQueryArg(opts.queryArg);
      console.log(JSON.stringify(platformPlanBuilder.buildPlanFromQuery(query), null, 2));
    } else if (command === 'catalog') {
      console.log(JSON.stringify(filterResolver.searchCatalog({
        site: opts.site,
        section: opts.section,
        keyword: opts.search
      }), null, 2));
    } else if (command === 'list') {
      console.log(JSON.stringify(profileManager.listProfiles(opts.profilesDir), null, 2));
    } else if (command === 'show') {
      const res = profileManager.resolveProfile({ id: opts.id, name: opts.name, profilesDir: opts.profilesDir });
      console.log(JSON.stringify(res.profile, null, 2));
    } else {
      console.error(
        '사용법:\n' +
        '  node tools/queryBuilder.js create --name "<이름>" [--id <ID>] --query \'<JSON>\' [--run <runId>]\n' +
        '  node tools/queryBuilder.js init-run (--id <ID> | --name "<이름>") --run <runId>\n' +
        '  node tools/queryBuilder.js update --id <ID> [--name "<새이름>"] [--query \'<JSON>\']\n' +
        '  node tools/queryBuilder.js ephemeral --run <runId> --query \'<JSON>\'\n' +
        '  node tools/queryBuilder.js preview --query \'<JSON>\'\n' +
        '  node tools/queryBuilder.js catalog [--site saramin|wanted|jobkorea] [--section <섹션>] [--search <키워드>]\n' +
        '  node tools/queryBuilder.js list\n' +
        '  node tools/queryBuilder.js show (--id <ID> | --name "<이름>")'
      );
      process.exit(1);
    }
  } catch (err) {
    if (err.code === 'AMBIGUOUS_PROFILE_NAME') {
      console.error(JSON.stringify({
        error: err.code,
        message: err.message,
        candidates: err.candidates
      }, null, 2));
    } else {
      console.error(err.message);
    }
    process.exit(1);
  }
}

module.exports = {
  loadCatalog: filterResolver.loadCatalog,
  normalizeQuery: filterResolver.normalizeQuery,
  computeFilterHash: filterResolver.computeFilterHash,
  formatQuerySummary: (q, cat) => filterResolver.formatQuerySummary(filterResolver.parseAndResolveQuery(q, cat || filterResolver.loadCatalog()), cat || filterResolver.loadCatalog()),
  buildPlanFromQuery: platformPlanBuilder.buildPlanFromQuery,
  searchCatalog: filterResolver.searchCatalog,
  createProfile: profileManager.createProfile,
  resolveProfile: profileManager.resolveProfile,
  updateProfile: profileManager.updateProfile,
  initRunFromProfile: profileManager.initRunFromProfile,
  initEphemeralRun: profileManager.initEphemeralRun,
  listProfiles: profileManager.listProfiles,
  loadRunCustomConfig: profileManager.loadRunCustomConfig
};
