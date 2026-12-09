require('dotenv').config();
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const { GiaoVien, sequelize } = require('../src/models');

function normalizeName(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/^[0-9]+\s*[-_.]*\s*/, '') // bỏ số thứ tự đầu file như "1- ", "48-", "10 - "
    .replace(/[^a-z0-9]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Ánh xạ các file tên viết tắt hoặc không có họ đệm
const FILE_NAME_ALIASES = {
  'tran kim thoai': 'tran thi kim thoai',
  'khanh huyen': 'tran thi khanh huyen',
  'nguyenthinhung': 'nguyen thi nhung',
  'quynhchau': 'mai quynh chau',
  'lycongthanh': 'ly cong thanh',
};

// Ảnh chân dung thật đã có sẵn trong Front-end/public/ cho các thầy/cô chưa có trong IMG/HINH THE BAN TRU
const PUBLIC_FALLBACK_PHOTOS = {
  'mai quynh chau': 'chau.jpg',
  'tran thi hong cam': 'cam.jfif',
  'vu quoc phong': 'qphong.jfif',
};

async function processPhotoToBothDirs(srcPath, gvId, beDir, feDir) {
  const filename = `gv_${gvId}.jpg`;
  const beOut = path.join(beDir, filename);
  const feOut = path.join(feDir, filename);

  const buffer = await sharp(srcPath)
    .rotate() // tự xoay theo EXIF
    .resize(300, 400, {
      fit: 'cover',
      position: 'top', // ưu tiên giữ phần đầu/mặt không bị cắt
    })
    .jpeg({ quality: 86, mozjpeg: true })
    .toBuffer();

  fs.writeFileSync(beOut, buffer);
  fs.writeFileSync(feOut, buffer);
}

async function run() {
  await sequelize.authenticate();
  const gvs = await GiaoVien.findAll({ order: [['id', 'ASC']], raw: true });

  const imgDir = path.resolve(__dirname, '../../IMG/HINH THE BAN TRU');
  const fePublicDir = path.resolve(__dirname, '../../Front-end/public');
  const beUploadDir = path.resolve(__dirname, '../uploads/avatars');
  const feUploadDir = path.resolve(__dirname, '../../Front-end/public/uploads/avatars');

  fs.mkdirSync(beUploadDir, { recursive: true });
  fs.mkdirSync(feUploadDir, { recursive: true });

  const files = fs.existsSync(imgDir)
    ? fs.readdirSync(imgDir).filter((f) => /\.(jpg|jpeg|png|webp|jfif)$/i.test(f))
    : [];

  // Map normalized teacher name -> teacher record
  const gvByNorm = new Map();
  for (const gv of gvs) {
    gvByNorm.set(normalizeName(gv.ho_ten), gv);
  }

  const matchedIds = new Set();
  const unmatchedFiles = [];

  for (const file of files) {
    const baseName = path.parse(file).name;
    let norm = normalizeName(baseName);
    if (FILE_NAME_ALIASES[norm]) {
      norm = FILE_NAME_ALIASES[norm];
    }
    const gv = gvByNorm.get(norm);
    if (!gv) {
      unmatchedFiles.push({ file, norm });
      continue;
    }
    await processPhotoToBothDirs(path.join(imgDir, file), gv.id, beUploadDir, feUploadDir);
    matchedIds.add(gv.id);
    console.log(`✅ [IMG] GV#${gv.id} ${gv.ho_ten}  <--  ${file}`);
  }

  // Kiểm tra fallback ảnh thật trong Front-end/public/ cho các thầy/cô còn lại
  for (const gv of gvs) {
    if (matchedIds.has(gv.id)) continue;
    const norm = normalizeName(gv.ho_ten);
    const pubFile = PUBLIC_FALLBACK_PHOTOS[norm];
    if (pubFile) {
      const pubPath = path.join(fePublicDir, pubFile);
      if (fs.existsSync(pubPath)) {
        await processPhotoToBothDirs(pubPath, gv.id, beUploadDir, feUploadDir);
        matchedIds.add(gv.id);
        console.log(`✅ [PUBLIC] GV#${gv.id} ${gv.ho_ten}  <--  ${pubFile}`);
      }
    }
  }

  const missingGvs = gvs.filter((g) => !matchedIds.has(g.id));
  console.log(`\n📊 Tổng kết: ${matchedIds.size}/${gvs.length} GV đã có ảnh thẻ.`);
  if (unmatchedFiles.length) {
    console.log('⚠️ File không khớp tên:', unmatchedFiles);
  }
  if (missingGvs.length) {
    console.log('ℹ️ GV chưa có ảnh (sẽ hiện khung dán 3x4):', missingGvs.map((g) => `${g.id}: ${g.ho_ten}`));
  }

  await sequelize.close();
}

run().catch((err) => {
  console.error('❌ Lỗi import ảnh GV:', err);
  process.exit(1);
});
