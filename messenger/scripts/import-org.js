'use strict';
// 사용법: npm run import-org -- <파일.json|파일.csv> [--deactivate-missing]
const fs = require('node:fs');
const file = process.argv[2];
if (!file) {
  console.error('사용법: npm run import-org -- <파일.json|파일.csv> [--deactivate-missing]');
  process.exit(1);
}
require('../server/init').ensureDefaults();
const { importOrg } = require('../server/org');
const s = importOrg(fs.readFileSync(file, 'utf8'), { deactivateMissing: process.argv.includes('--deactivate-missing') });
console.log(`조직도 가져오기 완료: 신규 ${s.created}명, 갱신 ${s.updated}명, 비활성 ${s.deactivated}명, 부서 ${s.departments}개`);
if (s.errors.length) console.log('경고:\n - ' + s.errors.join('\n - '));
console.log('※ 서버가 실행 중이라면 접속자 화면에는 새로고침 후 반영됩니다. (관리자 화면에서 가져오면 즉시 반영)');
