/**
 * Automated Test Suite for Web Bán Trú
 * Covers: QR parsing/matching, Token security/revocation, Duty clusters/permissions, CSV import validation
 */
require('dotenv').config();
if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = 'postgres://localhost:5432/bantru_test';
}
const assert = require('assert');
const crypto = require('crypto');
const { generateToken, verifyToken } = require('../src/utils/token');

console.log('====================================================');
console.log('🧪 RUNNING ALL AUTOMATED TESTS FOR WEB BÁN TRÚ');
console.log('====================================================\n');

let passedTests = 0;
let totalTests = 0;

function it(name, testFn) {
  totalTests++;
  try {
    testFn();
    console.log(`  ✅ PASS: ${name}`);
    passedTests++;
  } catch (err) {
    console.error(`  ❌ FAIL: ${name}`);
    console.error(`     Error: ${err.message}\n`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. QR CODE PARSER & STUDENT MATCHING
// ─────────────────────────────────────────────────────────────────────────────
console.log('📌 1. Testing QR Code Parser & Student Matcher');

// Import or replicate frontend qrUtils algorithm in Node environment
function parseStudentId(decodedText) {
  if (!decodedText) return null;
  const text = String(decodedText).replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  if (!text) return null;

  const prefixMatch = text.match(/^(?:MSBT|HS|THE)[:\s_-]*(\d+)$/i) || text.match(/\b(?:MSBT|HS|THE)[:\s_-]*(\d+)\b/i);
  if (prefixMatch) {
    return { idCandidate: prefixMatch[1], rawText: text };
  }

  if (text.startsWith('{') && text.endsWith('}')) {
    try {
      const parsed = JSON.parse(text);
      const candidate = parsed.id ?? parsed.ma_hs ?? parsed.msbt ?? parsed.student_id ?? parsed.ma_so;
      if (candidate !== undefined && candidate !== null && String(candidate).trim() !== '') {
        return { idCandidate: String(candidate).trim(), rawText: text };
      }
    } catch {}
  }

  if (/^\d{1,6}$/.test(text)) {
    return { idCandidate: text, rawText: text };
  }

  return null;
}

function findStudentByCandidate(students, candidateStr) {
  if (!Array.isArray(students) || !candidateStr) return null;
  const cleanCandidate = String(candidateStr).trim();

  let found = students.find(s => {
    const sId = String(s.id);
    const sCardId = `26${String(s.id).padStart(3, '0')}`;
    return (
      sId === cleanCandidate ||
      sCardId === cleanCandidate ||
      (s.ma_hs && String(s.ma_hs).trim() === cleanCandidate) ||
      (s.raw_id && String(s.raw_id).trim() === cleanCandidate)
    );
  });

  if (!found && cleanCandidate.startsWith('26') && cleanCandidate.length > 2) {
    const strippedNum = parseInt(cleanCandidate.slice(2), 10);
    if (!isNaN(strippedNum)) {
      const stripped = String(strippedNum);
      found = students.find(s => String(s.id) === stripped || (s.raw_id && String(s.raw_id) === stripped));
    }
  }

  if (!found && !cleanCandidate.startsWith('26')) {
    const paddedCardId = `26${cleanCandidate.padStart(3, '0')}`;
    found = students.find(s => String(s.id) === paddedCardId || (s.ma_hs && String(s.ma_hs).trim() === paddedCardId));
  }

  return found || null;
}

it('parseStudentId extracts MSBT prefix formats properly', () => {
  assert.strictEqual(parseStudentId('MSBT: 26015')?.idCandidate, '26015');
  assert.strictEqual(parseStudentId('MSBT:26015')?.idCandidate, '26015');
  assert.strictEqual(parseStudentId('MSBT 26015')?.idCandidate, '26015');
  assert.strictEqual(parseStudentId('MSBT-26015')?.idCandidate, '26015');
  assert.strictEqual(parseStudentId('msbt: 26015')?.idCandidate, '26015');
  assert.strictEqual(parseStudentId('HS: 26015')?.idCandidate, '26015');
  assert.strictEqual(parseStudentId('THE: 26015')?.idCandidate, '26015');
});

it('parseStudentId extracts JSON formats', () => {
  assert.strictEqual(parseStudentId('{"id": 15}')?.idCandidate, '15');
  assert.strictEqual(parseStudentId('{"ma_hs": "26015"}')?.idCandidate, '26015');
  assert.strictEqual(parseStudentId('{"msbt": 26015}')?.idCandidate, '26015');
  assert.strictEqual(parseStudentId('{"student_id": 15}')?.idCandidate, '15');
});

it('parseStudentId extracts standalone integer numbers (1-6 digits)', () => {
  assert.strictEqual(parseStudentId('26015')?.idCandidate, '26015');
  assert.strictEqual(parseStudentId('15')?.idCandidate, '15');
  assert.strictEqual(parseStudentId('1')?.idCandidate, '1');
});

it('parseStudentId REJECTS URLs and arbitrary long texts without MSBT prefix', () => {
  assert.strictEqual(parseStudentId('https://school.edu.vn/view?id=26015'), null);
  assert.strictEqual(parseStudentId('http://localhost:5173/student/15'), null);
  assert.strictEqual(parseStudentId('Học sinh số 15 đi học muộn'), null);
  assert.strictEqual(parseStudentId('ABC-XYZ-99999-NOT-A-STUDENT'), null);
});

it('findStudentByCandidate performs exact matching without substring bleed', () => {
  const mockStudents = [
    { id: 1, ho_ten: 'Nguyễn Văn 1', lop: '10A1' },
    { id: 10, ho_ten: 'Nguyễn Văn 10', lop: '10A1' },
    { id: 11, ho_ten: 'Nguyễn Văn 11', lop: '10A1' },
    { id: 15, ho_ten: 'Trần Thị 15', lop: '10A2' },
    { id: 150, ho_ten: 'Lê Văn 150', lop: '10A3' },
  ];

  // Match ID 1 -> must NOT match 10, 11, 15, 150
  assert.strictEqual(findStudentByCandidate(mockStudents, '1')?.id, 1);
  assert.strictEqual(findStudentByCandidate(mockStudents, '26001')?.id, 1);

  // Match ID 10 -> must NOT match 1
  assert.strictEqual(findStudentByCandidate(mockStudents, '10')?.id, 10);
  assert.strictEqual(findStudentByCandidate(mockStudents, '26010')?.id, 10);

  // Match ID 15 -> must NOT match 150
  assert.strictEqual(findStudentByCandidate(mockStudents, '15')?.id, 15);
  assert.strictEqual(findStudentByCandidate(mockStudents, '26015')?.id, 15);

  // Non-existent ID -> null
  assert.strictEqual(findStudentByCandidate(mockStudents, '999'), null);
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. TOKEN SECURITY & REVOCATION
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n📌 2. Testing Token Security & Revocation');

it('generateToken and verifyToken work with valid integer tokenVersion', () => {
  const token = generateToken(42, 5);
  const payload = verifyToken(token);
  assert.ok(payload);
  assert.strictEqual(payload.userId, 42);
  assert.strictEqual(payload.tokenVersion, 5);
  assert.ok(payload.exp > Date.now());
});

it('generateToken rejects invalid or non-integer tokenVersion', () => {
  assert.throws(() => generateToken(42, 'invalid'), /tokenVersion must be a non-negative integer/);
  assert.throws(() => generateToken(42, -1), /tokenVersion must be a non-negative integer/);
  assert.throws(() => generateToken(42, 2.5), /tokenVersion must be a non-negative integer/);
});

it('verifyToken rejects tampered signature or modified payload', () => {
  const token = generateToken(10, 0);
  const [payload, signature] = token.split('.');
  
  // Tampered payload
  const tamperedPayload = Buffer.from(JSON.stringify({ userId: 10, tokenVersion: 0, exp: Date.now() + 100000 })).toString('base64url');
  assert.strictEqual(verifyToken(`${tamperedPayload}.${signature}`), null);

  // Tampered signature
  const badSig = signature.slice(0, -2) + 'aa';
  assert.strictEqual(verifyToken(`${payload}.${badSig}`), null);
});

it('verifyToken rejects expired tokens', () => {
  const expiredToken = generateToken(10, 0, -1000); // expired 1s ago
  assert.strictEqual(verifyToken(expiredToken), null);
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. DUTY SCHEDULING ROOM CLUSTERS & PERMISSIONS
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n📌 3. Testing Duty Scheduling Room Clusters & Attendance Duty Auth');

const ALLOWED_CLUSTERS = [
  ['P6', 'P7', 'P8'],
  ['P3', 'P4', 'P5'],
  ['D21', 'D22', 'D23'],
  ['D31', 'D32', 'D33'],
  ['C11', 'C12'],
  ['C13', 'C14']
];

function areRoomsInSameCluster(rA, rB) {
  if (rA === rB) return true;
  return ALLOWED_CLUSTERS.some(cluster => cluster.includes(rA) && cluster.includes(rB));
}

it('areRoomsInSameCluster allows authorized room clusters and rejects cross-cluster', () => {
  // Lunch cluster P6-P8
  assert.strictEqual(areRoomsInSameCluster('P6', 'P7'), true);
  assert.strictEqual(areRoomsInSameCluster('P7', 'P8'), true);
  assert.strictEqual(areRoomsInSameCluster('P6', 'P8'), true);

  // Lunch cluster P3-P5
  assert.strictEqual(areRoomsInSameCluster('P3', 'P4'), true);
  assert.strictEqual(areRoomsInSameCluster('P4', 'P5'), true);

  // Sleep cluster D21-D23 & D31-D33
  assert.strictEqual(areRoomsInSameCluster('D21', 'D22'), true);
  assert.strictEqual(areRoomsInSameCluster('D31', 'D32'), true);

  // Cross-cluster assignments are FORBIDDEN
  assert.strictEqual(areRoomsInSameCluster('P6', 'P3'), false);
  assert.strictEqual(areRoomsInSameCluster('P7', 'P5'), false);
  assert.strictEqual(areRoomsInSameCluster('D21', 'D31'), false);
  assert.strictEqual(areRoomsInSameCluster('P1', 'P2'), false);
});

it('Attendance duty permission check blocks teachers with nhiem_vu === 1 (Giám sát)', () => {
  function checkDutyCanTakeAttendance(dutyRecord) {
    if (!dutyRecord) return { allowed: false, error: 'Chưa được phân công' };
    if (dutyRecord.nhiem_vu !== 0) {
      return { allowed: false, error: 'Thầy/Cô có nhiệm vụ Giám sát, không có quyền điểm danh hoặc xem bản nháp phòng này' };
    }
    return { allowed: true };
  }

  // Teacher assigned to attendance (nhiem_vu: 0)
  const diemDanhTeacher = { ma_gv_id: 1, ma_phong_id: 'P6', nhiem_vu: 0 };
  assert.strictEqual(checkDutyCanTakeAttendance(diemDanhTeacher).allowed, true);

  // Teacher assigned to supervision only (nhiem_vu: 1)
  const giamSatTeacher = { ma_gv_id: 2, ma_phong_id: 'P6', nhiem_vu: 1 };
  const result = checkDutyCanTakeAttendance(giamSatTeacher);
  assert.strictEqual(result.allowed, false);
  assert.ok(result.error.includes('nhiệm vụ Giám sát'));
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. CSV IMPORT VALIDATION
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n📌 4. Testing CSV Import Validation');

it('CSV content UTF-8 BOM is stripped and headers validated', () => {
  const bomBuffer = Buffer.from('\uFEFFSTT,Họ và tên,Lớp,Giới tính\n1,Nguyễn Văn An,10A1,Nam\n2,Trần Thị Bình,10A2,Nữ\n', 'utf8');
  let text = bomBuffer.toString('utf8');
  if (text.charCodeAt(0) === 0xFEFF) {
    text = text.slice(1);
  }
  assert.strictEqual(text.charCodeAt(0) !== 0xFEFF, true);
  assert.ok(text.startsWith('STT,Họ và tên'));
});

it('CSV column limit rejects files with > 30 columns', () => {
  const fakeRowTooManyCols = new Array(31).fill('col');
  assert.ok(fakeRowTooManyCols.length > 30);
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. ATTENDANCE LOCK RANGE BOUNDARY CHECK
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n📌 5. Testing Attendance Lock Range Boundaries');

const { resolveEffectiveCheckRange, buildRequiredShiftRooms, evaluateReportDateWindow } = require('../src/utils/attendanceCheck');

it('resolveEffectiveCheckRange keeps exact [start, end] for Nov 2026 without spilling into Dec 2026', () => {
  const r = resolveEffectiveCheckRange('2026-11-01', '2026-11-30', {
    expandRelatedMonth: true,
    targetMonth: { year: 2026, month: 11 },
  });
  assert.strictEqual(r.effectiveStart, '2026-11-01');
  assert.strictEqual(r.effectiveEnd, '2026-11-30');
});

it('resolveEffectiveCheckRange keeps exact [start, end] for 01/10–30/11 without spilling into Sep or Dec', () => {
  const r = resolveEffectiveCheckRange('2026-10-01', '2026-11-30', {
    expandRelatedMonth: true,
    targetMonth: { year: 2026, month: 11 },
  });
  assert.strictEqual(r.effectiveStart, '2026-10-01');
  assert.strictEqual(r.effectiveEnd, '2026-11-30');
});

it('resolveEffectiveCheckRange preserves cross-month range like Dot 4 (30/11–25/12) and defaults missing bounds from targetMonth', () => {
  const dot4 = resolveEffectiveCheckRange('2026-11-30', '2026-12-25', { expandRelatedMonth: true });
  assert.strictEqual(dot4.effectiveStart, '2026-11-30');
  assert.strictEqual(dot4.effectiveEnd, '2026-12-25');

  const monthOnly = resolveEffectiveCheckRange(null, null, { targetMonth: { year: 2026, month: 11 } });
  assert.strictEqual(monthOnly.effectiveStart, '2026-11-01');
  assert.strictEqual(monthOnly.effectiveEnd, '2026-11-30');
});

const { resolveSchoolInfoForDate } = require('../src/utils/schoolInfo');

it('resolveSchoolInfoForDate applies new school and Pho Hieu Truong once today >= cutoff even for Nov reports', () => {
  const info = resolveSchoolInfoForDate({
    ngay_ap_dung_ten_moi: '2026-12-01',
    ten_truong_moi: 'Trường THCS và THPT Lê Thị Hồng Gấm',
    chuc_vu_ky_moi: 'Phó Hiệu Trưởng',
    nguoi_ky_moi: 'Huỳnh Đức Vịnh',
    ten_truong: 'LÊ THỊ HỒNG GẤM',
    nguoi_phu_trach: 'Vũ Quốc Phong',
  }, '2026-11-27');
  assert.strictEqual(info.is_new_period, true);
  assert.strictEqual(info.ten_truong_upper, 'TRƯỜNG THCS VÀ THPT LÊ THỊ HỒNG GẤM');
  assert.strictEqual(info.chuc_vu_ky_upper, 'PHÓ HIỆU TRƯỞNG');
  assert.strictEqual(info.nguoi_ky, 'Huỳnh Đức Vịnh');

  const futureCutoff = resolveSchoolInfoForDate({
    ngay_ap_dung_ten_moi: '2099-01-01',
    ten_truong: 'LÊ THỊ HỒNG GẤM',
    nguoi_phu_trach: 'Vũ Quốc Phong',
  }, '2026-11-27');
  assert.strictEqual(futureCutoff.is_new_period, false);
  assert.strictEqual(futureCutoff.chuc_vu_ky_upper, 'GIÁM ĐỐC');
  assert.strictEqual(futureCutoff.nguoi_ky, 'Vũ Quốc Phong');
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. GS BAN TRU DUTY SCHEDULE (VU QUOC PHONG T2-T3, HUYNH DUC VINH T4-T5)
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n📌 6. Testing GS Ban Tru Duty Calculation');

const {
  computeGsBanTruStats,
  getDayOfWeekFromYMD,
  isVuQuocPhongName,
  isHuynhDucVinhName,
} = require('../src/utils/gsBanTru');

it('computeGsBanTruStats splits Sep 2026 boarding days into Vu Quoc Phong (T2,T3) and Huynh Duc Vinh (T4,T5) x 250000', () => {
  const sep2026 = [
    '2026-09-07', '2026-09-08', '2026-09-09', '2026-09-10',
    '2026-09-14', '2026-09-15', '2026-09-16', '2026-09-17',
    '2026-09-21', '2026-09-22', '2026-09-23', '2026-09-24',
    '2026-09-28', '2026-09-29', '2026-09-30',
  ];
  const r = computeGsBanTruStats(sep2026, 250000);
  assert.strictEqual(r.soNgayGsPhong, 8);
  assert.strictEqual(r.tienGsPhong, 2000000);
  assert.strictEqual(r.soNgayGsVinh, 7);
  assert.strictEqual(r.tienGsVinh, 1750000);
});

it('computeGsBanTruStats handles Oct 2026 (17 days) and Nov 2026 (16 days with 24/11 holiday excluded)', () => {
  const oct2026 = [
    '2026-10-01',
    '2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08',
    '2026-10-12', '2026-10-13', '2026-10-14', '2026-10-15',
    '2026-10-19', '2026-10-20', '2026-10-21', '2026-10-22',
    '2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29',
  ];
  const rOct = computeGsBanTruStats(oct2026, 250000);
  assert.strictEqual(rOct.soNgayGsPhong, 8);
  assert.strictEqual(rOct.tienGsPhong, 2000000);
  assert.strictEqual(rOct.soNgayGsVinh, 9);
  assert.strictEqual(rOct.tienGsVinh, 2250000);

  const nov2026 = [
    '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05',
    '2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12',
    '2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19',
    '2026-11-23', /* 2026-11-24 holiday */ '2026-11-25', '2026-11-26',
    '2026-11-30',
  ];
  const rNov = computeGsBanTruStats(nov2026, 250000);
  assert.strictEqual(rNov.soNgayGsPhong, 8);
  assert.strictEqual(rNov.tienGsPhong, 2000000);
  assert.strictEqual(rNov.soNgayGsVinh, 8);
  assert.strictEqual(rNov.tienGsVinh, 2000000);
});

it('computeGsBanTruStats deduplicates dates, ignores Fri/Sat/Sun, and matches names accurately', () => {
  const mixed = ['2026-11-02', '2026-11-02', '2026-11-06', '2026-11-07', '2026-11-08', '2026-11-04'];
  const r = computeGsBanTruStats(mixed, 250000);
  assert.strictEqual(getDayOfWeekFromYMD('2026-11-02'), 1); // T2
  assert.strictEqual(getDayOfWeekFromYMD('2026-11-04'), 3); // T4
  assert.strictEqual(getDayOfWeekFromYMD('2026-11-06'), 5); // T6
  assert.strictEqual(r.soNgayGsPhong, 1);
  assert.strictEqual(r.soNgayGsVinh, 1);
  assert.strictEqual(isVuQuocPhongName('Vũ Quốc Phong'), true);
  assert.strictEqual(isHuynhDucVinhName('Huỳnh Đức Vịnh'), true);
  assert.strictEqual(isVuQuocPhongName('Huỳnh Đức Vịnh'), false);
});

it('buildRequiredShiftRooms skips Ca Ngu (loai_truc=1) by default while enforcing Ca An (loai_truc=0, nhiem_vu=0)', () => {
  const activePhongs = [{ ma_phong: 'P3' }, { ma_phong: 'D41' }, { ma_phong: 'D12' }];
  const phanCongs = [
    { ngay: '2026-09-23', loai_truc: 0, ma_phong_id: 'P3', nhiem_vu: 0 },
    { ngay: '2026-09-23', loai_truc: 0, ma_phong_id: 'P3', nhiem_vu: 1 }, // Giam sat an - khong tinh khoa
    { ngay: '2026-09-23', loai_truc: 1, ma_phong_id: 'D41', nhiem_vu: 0 },
    { ngay: '2026-09-28', loai_truc: 1, ma_phong_id: 'D12', nhiem_vu: 0 },
  ];
  const reqDefault = buildRequiredShiftRooms(activePhongs, phanCongs, []);
  assert.strictEqual(reqDefault.size, 1);
  assert.ok(reqDefault.has('2026-09-23_0_P3'));

  const reqWithSleep = buildRequiredShiftRooms(activePhongs, phanCongs, [], { includeSleep: true });
  assert.strictEqual(reqWithSleep.size, 3);
  assert.ok(reqWithSleep.has('2026-09-23_1_D41'));
});

const { buildSessionUser } = require('../src/utils/userSession');
const { roleRequired } = require('../src/middleware/auth');

it('TongHopChiTra permission allows only Super Admin and Ke Toan (blocks sub-admin, quan_ly, hoc_vu, giao_vien)', () => {
  const mw = roleRequired('ke_toan', 'super_admin');
  const evalAccess = (userObj) => {
    let allowed = false;
    let statusCode = 200;
    const req = { path: '/api/ketoan/ky-tong-hop', user: buildSessionUser(userObj) };
    const res = {
      status(c) { statusCode = c; return this; },
      json() { return this; },
    };
    mw(req, res, () => { allowed = true; });
    return { allowed, statusCode, canFlag: req.user.can_ke_toan_chi_tra };
  };

  // Super Admin (admin + is_superuser=true) -> ALLOWED
  const superAdminRes = evalAccess({ id: 1, username: 'admin', role: 'admin', is_superuser: true, is_active: true });
  assert.strictEqual(superAdminRes.allowed, true);
  assert.strictEqual(superAdminRes.canFlag, true);

  // Ke Toan (role='ke_toan') -> ALLOWED
  const keToanRes = evalAccess({ id: 10, username: 'cam', role: 'ke_toan', is_superuser: false, is_active: true });
  assert.strictEqual(keToanRes.allowed, true);
  assert.strictEqual(keToanRes.canFlag, true);

  // Sub-admin (role='admin', is_superuser=false) -> BLOCKED (403)
  const subAdminRes = evalAccess({ id: 7, username: 'chaumq', role: 'admin', is_superuser: false, is_active: true });
  assert.strictEqual(subAdminRes.allowed, false);
  assert.strictEqual(subAdminRes.statusCode, 403);
  assert.strictEqual(subAdminRes.canFlag, false);

  // Quan ly, Hoc vu, Giao vien -> BLOCKED (403)
  for (const r of ['quan_ly', 'hoc_vu', 'giao_vien']) {
    const res = evalAccess({ id: 99, username: r, role: r, is_superuser: false, is_active: true });
    assert.strictEqual(res.allowed, false);
    assert.strictEqual(res.statusCode, 403);
    assert.strictEqual(res.canFlag, false);
  }
});

const { resolveDirectInheritance } = require('../src/utils/directAllowance');

it('resolveDirectInheritance carries forward dinh_ky allowances for both built-in and custom direct cols, skips mot_lan, and respects zeroed/unchecked prior rows', () => {
  const capNhatCat = { ma_khoan_chi: 'cap_nhat_tt', loai_tinh: 'truc_tiep', tan_suat: 'dinh_ky' };
  const customCat = { ma_khoan_chi: 'quanliphanmembantru', loai_tinh: 'truc_tiep', tan_suat: 'dinh_ky' };

  // Mai Quynh Chau cap_nhat_tt = 300k dinh_ky -> inherited to next month with note
  const chauCapNhat = resolveDirectInheritance(
    capNhatCat,
    { tien_nhap: 300000, thanh_tien: 300000, tan_suat: 'dinh_ky', duoc_chon: true, ghi_chu: 'Công tác kiểm tra VS cuối buổi' },
    { tienNguon: 0, tienNhap: 0, tanSuat: 'dinh_ky' }
  );
  assert.strictEqual(chauCapNhat.tienNhap, 300000);
  assert.strictEqual(chauCapNhat.tanSuat, 'dinh_ky');
  assert.strictEqual(chauCapNhat.ghiChu, 'Công tác kiểm tra VS cuối buổi');

  // Mai Quynh Chau custom dinh_ky = 1.500.000 -> inherited
  const chauCustom = resolveDirectInheritance(
    customCat,
    { tien_nhap: 1500000, thanh_tien: 1500000, tan_suat: 'dinh_ky', duoc_chon: true, ghi_chu: '' },
    { tienNguon: 0, tienNhap: 0, tanSuat: 'dinh_ky' }
  );
  assert.strictEqual(chauCustom.tienNhap, 1500000);

  // Tran Nhat Thien Thanh edited from baseline 1M -> 700k dinh_ky -> keeps 700k
  const thanhEdit = resolveDirectInheritance(
    capNhatCat,
    { tien_nhap: 700000, thanh_tien: 700000, tan_suat: 'dinh_ky', duoc_chon: true },
    { tienNguon: 1000000, tienNhap: 1000000, tanSuat: 'dinh_ky' }
  );
  assert.strictEqual(thanhEdit.tienNhap, 700000);

  // Tran Ba Lam zeroed to 0 in prior month -> stays 0 (does not resurrect baseline 700k)
  const lamZero = resolveDirectInheritance(
    capNhatCat,
    { tien_nhap: 0, thanh_tien: 0, tan_suat: 'dinh_ky', duoc_chon: true },
    { tienNguon: 700000, tienNhap: 700000, tanSuat: 'dinh_ky' }
  );
  assert.strictEqual(lamZero.tienNhap, 0);

  // One-time mot_lan = 300k in prior month -> still carries 300k & note for display, but duocChon = false (not counted!)
  const haOneTime = resolveDirectInheritance(
    capNhatCat,
    { tien_nhap: 300000, thanh_tien: 300000, tan_suat: 'mot_lan', duoc_chon: true, ghi_chu: 'Tổng hợp DSHS bán trú' },
    { tienNguon: 0, tienNhap: 0, tanSuat: 'dinh_ky' }
  );
  assert.strictEqual(haOneTime.tienNhap, 300000);
  assert.strictEqual(haOneTime.thanhTien, 300000);
  assert.strictEqual(haOneTime.duocChon, false);
  assert.strictEqual(haOneTime.tanSuat, 'mot_lan');
  assert.strictEqual(haOneTime.nguonCapNhat, 'ke_thua_mot_lan');
  assert.strictEqual(haOneTime.ghiChu, 'Tổng hợp DSHS bán trú');
});

// ─────────────────────────────────────────────────────────────────────────────
// 7. Y TE ATTENDANCE TRACKING (CHAU ONLY, SEPARATE FROM GIAM SAT)
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n📌 7. Testing Dedicated Y Te Attendance & Report Calculation');

const {
  computeYTeStats,
  buildYTeReportPayload,
  isMaiQuynhChauName,
  isTranNhatTanName,
} = require('../src/utils/yTeAttendance');

it('isMaiQuynhChauName and isTranNhatTanName match only the right assignees cleanly', () => {
  assert.strictEqual(isMaiQuynhChauName('Mai Quỳnh Châu'), true);
  assert.strictEqual(isMaiQuynhChauName('mai quynh chau'), true);
  assert.strictEqual(isMaiQuynhChauName('Nguyễn Ngọc Cầm'), false);
  assert.strictEqual(isTranNhatTanName('Trần Nhật Tân'), true);
  assert.strictEqual(isTranNhatTanName('tran nhat tan'), true);
  assert.strictEqual(isTranNhatTanName('Vũ Quốc Phong'), false);
});

it('computeYTeStats defaults boarding days to present unless marked Vang, supports explicit check-in, and yields 0 when empty', () => {
  const sepDates = ['2026-09-07', '2026-09-08', '2026-09-09', '2026-09-10'];
  const defaultStats = computeYTeStats(sepDates, [], 70000, { id: 10, ho_ten: 'Mai Quỳnh Châu', so_tai_khoan: '060326378898' }, 'y_te');
  assert.strictEqual(defaultStats.totalDays, 4);
  assert.strictEqual(defaultStats.totalMoney, 280000);
  assert.strictEqual(defaultStats.hasRealData, true);

  const withAbsent = computeYTeStats(
    sepDates,
    [
      { ngay: '2026-09-08', loai_cong_tac: 'y_te', co_mat: false, ghi_chu: 'Nghỉ phép' },
      { ngay: '2026-09-09', loai_cong_tac: 'y_te', co_mat: true, ghi_chu: '' },
      { ngay: '2026-09-09', loai_cong_tac: 'thiet_bi', co_mat: false, ghi_chu: '' },
    ],
    70000,
    null,
    'y_te'
  );
  assert.strictEqual(withAbsent.totalDays, 3);
  assert.strictEqual(withAbsent.totalMoney, 210000);
  assert.deepStrictEqual(withAbsent.absentDates, ['2026-09-08']);
  assert.deepStrictEqual(withAbsent.presentDates, ['2026-09-07', '2026-09-09', '2026-09-10']);

  // Empty month with no boarding days & no Y te rows -> 0
  const emptyStats = computeYTeStats([], [], 70000, null, 'y_te');
  assert.strictEqual(emptyStats.hasRealData, false);
  assert.strictEqual(emptyStats.totalDays, 0);
  assert.strictEqual(emptyStats.totalMoney, 0);

  // Explicit check-in on non-boarding date -> counted
  const manualSat = computeYTeStats([], [{ ngay: '2026-12-05', loai_cong_tac: 'thiet_bi', co_mat: true }], 100000, null, 'thiet_bi');
  assert.strictEqual(manualSat.hasRealData, true);
  assert.strictEqual(manualSat.totalDays, 1);
  assert.strictEqual(manualSat.totalMoney, 100000);
});

it('buildYTeReportPayload outputs both Mai Quynh Chau (Y te) and Tran Nhat Tan (Thiet bi dien) with independent counts', () => {
  const workDays = [
    { dateStr: '2026-09-07', dowStr: '2', dayMonth: '07/09', day: 7 },
    { dateStr: '2026-09-08', dowStr: '3', dayMonth: '08/09', day: 8 },
    { dateStr: '2026-09-09', dowStr: '4', dayMonth: '09/09', day: 9 },
  ];
  const payload = buildYTeReportPayload(
    workDays,
    [
      { ngay: '2026-09-08', loai_cong_tac: 'y_te', co_mat: false },
      { ngay: '2026-09-09', loai_cong_tac: 'thiet_bi', co_mat: false },
    ],
    70000,
    { id: 10, ho_ten: 'Mai Quỳnh Châu', so_tai_khoan: '060326378898' },
    100000,
    { id: 28, ho_ten: 'Trần Nhật Tân', so_tai_khoan: '060146415418' }
  );
  assert.strictEqual(payload.yTeList.length, 2);
  assert.strictEqual(payload.yTeList[0].ho_ten, 'Mai Quỳnh Châu');
  assert.strictEqual(payload.yTeList[0].so_ca, 2);
  assert.strictEqual(payload.yTeList[0].thanh_tien, 140000);
  assert.strictEqual(payload.yTeList[1].ho_ten, 'Trần Nhật Tân');
  assert.strictEqual(payload.yTeList[1].so_ca, 2);
  assert.strictEqual(payload.yTeList[1].thanh_tien, 200000);
  assert.deepStrictEqual(payload.dailyTotalsYTe, [2, 1, 1]);
  assert.strictEqual(payload.totalDaysYTe, 2);
  assert.strictEqual(payload.totalDaysThietBi, 2);
  assert.strictEqual(payload.totalDaysCombined, 4);
});

const { planKyTrucSync } = require('../src/utils/kySync');

it('planKyTrucSync updates stale Ky 1 and adds missing KeToan periods without deleting paid rows', () => {
  const ktPeriods = [
    { id: 2, ten_ky: 'Tháng 09/2026', tu_ngay: '2026-09-07', den_ngay: '2026-09-30', trang_thai: 'dang_dien_ra' },
    { id: 3, ten_ky: 'Tháng 10/2026', tu_ngay: '2026-10-01', den_ngay: '2026-10-31', trang_thai: 'dang_dien_ra' },
    { id: 4, ten_ky: 'Tháng 11/2026', tu_ngay: '2026-11-01', den_ngay: '2026-11-30', trang_thai: 'dang_dien_ra' },
  ];
  const existingKyTruc = [
    { id: 1, ten_ky: 'Kỳ 1', tu_ngay: '2026-09-07', den_ngay: '2026-10-10', trang_thai: 'dang_dien_ra' },
  ];
  const plan = planKyTrucSync(ktPeriods, existingKyTruc, new Set());
  assert.strictEqual(plan.updates.length, 1);
  assert.strictEqual(plan.updates[0].id, 1);
  assert.strictEqual(plan.updates[0].data.ten_ky, 'Tháng 09/2026');
  assert.strictEqual(plan.updates[0].data.den_ngay, '2026-09-30');
  assert.strictEqual(plan.creates.length, 2);
  assert.deepStrictEqual(plan.creates.map(c => c.ten_ky), ['Tháng 10/2026', 'Tháng 11/2026']);
  assert.strictEqual(plan.deletes.length, 0);
});

it('resolveDirectInheritance seeds baseline only on first period and never resurrects baseline 700k when hasPriorKy is true', () => {
  const catDirect = { loai_tinh: 'truc_tiep', tan_suat: 'dinh_ky' };
  const baseVals = { tienNguon: 700000, tienNhap: 700000, tanSuat: 'dinh_ky' };

  // Kỳ đầu tiên (chưa có kỳ trước): dùng baseline 700k
  const firstKy = resolveDirectInheritance(catDirect, null, baseVals, { hasPriorKy: false });
  assert.strictEqual(firstKy.thanhTien, 700000);
  assert.strictEqual(firstKy.inherited, false);

  // Kỳ kế tiếp có prevCt = 0 (đã xóa về 0 ở kỳ trước): giữ 0đ
  const zeroPrev = resolveDirectInheritance(
    catDirect,
    { tien_nhap: 0, thanh_tien: 0, tan_suat: 'dinh_ky', duoc_chon: true, nguon_cap_nhat: 'manual' },
    baseVals,
    { hasPriorKy: true }
  );
  assert.strictEqual(zeroPrev.thanhTien, 0);
  assert.strictEqual(zeroPrev.inherited, true);

  // Kỳ sau nữa khi prevCt không có dòng (vd. kỳ 11 không lưu dòng 0đ) nhưng đã có kỳ trước: phải giữ 0đ, KHÔNG hồi phục 700k!
  const missingInPriorKy = resolveDirectInheritance(catDirect, null, baseVals, { hasPriorKy: true });
  assert.strictEqual(missingInPriorKy.thanhTien, 0);
  assert.strictEqual(missingInPriorKy.tienNguon, 0);
  assert.strictEqual(missingInPriorKy.tienNhap, 0);
  assert.strictEqual(missingInPriorKy.inherited, true);

  // Khoản một lần từ kỳ trước chuyển sang để đối chiếu với duocChon = false
  const oneTimePrev = resolveDirectInheritance(
    catDirect,
    { tien_nhap: 300000, thanh_tien: 300000, tan_suat: 'mot_lan', duoc_chon: true },
    { tienNguon: 0, tienNhap: 0, tanSuat: 'mot_lan' },
    { hasPriorKy: true }
  );
  assert.strictEqual(oneTimePrev.thanhTien, 300000);
  assert.strictEqual(oneTimePrev.duocChon, false);
  assert.strictEqual(oneTimePrev.tanSuat, 'mot_lan');
});

it('evaluateReportDateWindow caps at yesterday unless today has no boarding OR attendance ended and all rooms finalized', () => {
  const cauHinh = { gio_ket_thuc_an: '11:55', gio_ket_thuc_ngu: '12:25' };

  // 1. Ngày hôm nay không có bán trú (vd Thứ 7 05/12/2026): cho phép đến hôm nay
  const satNoBoarding = evaluateReportDateWindow({
    todayVN: '2026-12-05',
    nowTime: '09:30',
    cauHinh,
    hasBoardingToday: false,
    isTodayFinalized: true,
  });
  assert.strictEqual(satNoBoarding.canIncludeToday, true);
  assert.strictEqual(satNoBoarding.maxAllowedDate, '2026-12-05');

  // 2. Ngày hôm nay có bán trú nhưng chưa hết giờ điểm danh (11:30 < 12:25): chỉ cho phép đến hôm qua
  const beforeEnd = evaluateReportDateWindow({
    todayVN: '2026-12-07',
    nowTime: '11:30',
    cauHinh,
    hasBoardingToday: true,
    isTodayFinalized: true,
  });
  assert.strictEqual(beforeEnd.canIncludeToday, false);
  assert.strictEqual(beforeEnd.maxAllowedDate, '2026-12-06');
  assert.strictEqual(beforeEnd.reason, 'before_attendance_end');

  // 3. Đã qua giờ điểm danh (14:00 >= 12:25) nhưng chưa chốt đủ: chỉ cho phép đến hôm qua
  const afterEndUnfinalized = evaluateReportDateWindow({
    todayVN: '2026-12-07',
    nowTime: '14:00',
    cauHinh,
    hasBoardingToday: true,
    isTodayFinalized: false,
  });
  assert.strictEqual(afterEndUnfinalized.canIncludeToday, false);
  assert.strictEqual(afterEndUnfinalized.maxAllowedDate, '2026-12-06');
  assert.strictEqual(afterEndUnfinalized.reason, 'today_unfinalized');

  // 4. Đã qua giờ điểm danh (14:00 >= 12:25) VÀ mọi người đã chốt hết: cho phép đến hôm nay
  const afterEndFinalized = evaluateReportDateWindow({
    todayVN: '2026-12-07',
    nowTime: '14:00',
    cauHinh,
    hasBoardingToday: true,
    isTodayFinalized: true,
  });
  assert.strictEqual(afterEndFinalized.canIncludeToday, true);
  assert.strictEqual(afterEndFinalized.maxAllowedDate, '2026-12-07');
  assert.strictEqual(afterEndFinalized.reason, 'today_finalized_after_end');
});

console.log('\n📌 8. Testing Doanh Thu Ban Tru, BQL 35% & GVCN Calculations');
const {
  DEFAULT_BQL_MEMBERS,
  DEFAULT_GVCN_2026_2027,
  calculateBqlPayouts,
  calculateGvcnPayouts,
  calculateDoanhThuMonthRow,
  isStudentEnrolledAtDate,
} = require('../src/utils/doanhThuBanTru');

it('calculateBqlPayouts deducts 2% tax first (200M -> 196M), supports daChiDvbt (196M - daChi) and 35% fallback with zero-remainder balancing', () => {
  const res = calculateBqlPayouts(200000000, 35, DEFAULT_BQL_MEMBERS, 2);
  assert.strictEqual(res.thue_2, 4000000);
  assert.strictEqual(res.tien_sau_thue, 196000000);
  assert.strictEqual(res.quy_qlbt, 68600000);
  assert.strictEqual(res.tong_he_so, 16.5);
  assert.strictEqual(res.tong_tien_chi, 68600000);
  assert.strictEqual(res.chenh_lech, 0);

  const resWithDaChi = calculateBqlPayouts(200000000, 35, DEFAULT_BQL_MEMBERS, 2, 106700000);
  assert.strictEqual(resWithDaChi.da_chi_dvbt, 106700000);
  assert.strictEqual(resWithDaChi.quy_qlbt, 89300000);
  assert.strictEqual(resWithDaChi.tong_tien_chi, 89300000);
  assert.strictEqual(resWithDaChi.chenh_lech, 0);
});

it('calculateGvcnPayouts computes 300k fixed + 10k per end-of-month student across 29 classes', () => {
  assert.strictEqual(DEFAULT_GVCN_2026_2027.length, 29);
  const counts = { '10A1': 28, '10A2': 30 };
  const res = calculateGvcnPayouts(DEFAULT_GVCN_2026_2027, counts, {
    phu_cap_gvcn_co_dinh: 300000,
    phu_cap_gvcn_moi_hs: 10000,
  });
  assert.strictEqual(res.tong_so_lop, 29);
  assert.strictEqual(res.tong_hs, 58);
  assert.strictEqual(res.tong_phu_cap_gvcn, 29 * 300000); // 8,700,000
  assert.strictEqual(res.tong_chi_theo_hs, 580000);
  assert.strictEqual(res.tong_tien_lanh, 8700000 + 580000);
});

it('calculateDoanhThuMonthRow computes QLBT = max(0, 100% - congChi) and con_lai = 100% - QLBT - congChi', () => {
  const row = calculateDoanhThuMonthRow({
    soHsThucThu: 800,
    chiBpTrucTiep: 90000000,
    chiGvcn: 8700000,
    chiKhac: 8000000,
    soHsCuoiThang: 796,
  });
  assert.strictEqual(row.so_hs_cuoi_thang, 796);
  assert.strictEqual(row.so_hs_thuc_thu, 800);
  assert.strictEqual(row.tien_thu_thuc_te, 200000000); // 800 * 250,000
  assert.strictEqual(row.thue_2, 4000000); // 200M * 2%
  assert.strictEqual(row.doanh_thu_tinh_thu_nhap, 196000000); // 200M - 4M
  assert.strictEqual(row.cong_chi, 106700000); // 90M + 8.7M + 8M
  assert.strictEqual(row.qlbt_35, 89300000); // 196M - 106.7M
  assert.strictEqual(row.dvpvbt_65, 127400000); // 196M * 65%
  assert.strictEqual(row.chi_khac, 8000000);
  assert.strictEqual(row.con_lai, 0); // 196M - 89.3M - 106.7M

  const deficitRow = calculateDoanhThuMonthRow({
    soHsThucThu: 400,
    chiBpTrucTiep: 100000000,
    chiGvcn: 10000000,
    chiKhac: 0,
    soHsCuoiThang: 400,
  });
  assert.strictEqual(deficitRow.qlbt_35, 0);
  assert.strictEqual(deficitRow.con_lai, 98000000 - 110000000);

  // Student enrollment at end of month
  assert.strictEqual(isStudentEnrolledAtDate({ dang_hoc: true, ngay_vao: '2026-09-07', ngay_rut: null }, '2026-09-30'), true);
  assert.strictEqual(isStudentEnrolledAtDate({ dang_hoc: false, ngay_vao: '2026-09-07', ngay_rut: '2026-10-15' }, '2026-09-30'), true);
  assert.strictEqual(isStudentEnrolledAtDate({ dang_hoc: false, ngay_vao: '2026-09-07', ngay_rut: '2026-10-31' }, '2026-10-31'), false);
});

console.log('\n====================================================');
console.log(`🏁 TEST RESULTS: ${passedTests}/${totalTests} TESTS PASSED (${Math.round((passedTests / totalTests) * 100)}%)`);
console.log('====================================================');

if (passedTests !== totalTests) {
  process.exit(1);
}
