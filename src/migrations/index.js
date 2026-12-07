/**
 * Versioned Migration Runner using table `_schema_migrations`
 */
const isProd = process.env.NODE_ENV === 'production';

const migrations = [
  {
    id: '001_core_tables_and_columns',
    up: async (sequelize, models) => {
      // 1. Tạo bảng nếu chưa tồn tại (chỉ sync an toàn, không alter trong prod)
      if (!isProd) {
        if (models.CauHinhNgay) await models.CauHinhNgay.sync();
        if (models.LichSuThaoTac) await models.LichSuThaoTac.sync();
        if (models.BaoCaoTruc) await models.BaoCaoTruc.sync();
        if (models.DiemDanhDraft) await models.DiemDanhDraft.sync();
      }

      // 2. Thêm các cột cốt lõi
      await sequelize.query(`
        ALTER TABLE "quanli_hocsinh" ADD COLUMN IF NOT EXISTS "ngay_vao" DATE;
        ALTER TABLE "quanli_hocsinh" ADD COLUMN IF NOT EXISTS "ngay_rut" DATE;
        ALTER TABLE "accounts_staffuser" ADD COLUMN IF NOT EXISTS "giao_vien_id" INTEGER;
        ALTER TABLE "accounts_staffuser" ADD COLUMN IF NOT EXISTS "token_version" INTEGER DEFAULT 0;
        ALTER TYPE "enum_accounts_staffuser_role" ADD VALUE IF NOT EXISTS 'giao_vien';
        ALTER TABLE "nghiepvu_diemdanhhs" ADD COLUMN IF NOT EXISTS "thoi_gian_diem_danh_an" TIMESTAMPTZ;
        ALTER TABLE "nghiepvu_diemdanhhs" ADD COLUMN IF NOT EXISTS "thoi_gian_diem_danh_ngu" TIMESTAMPTZ;
        ALTER TABLE "nghiepvu_diemdanhhs" ADD COLUMN IF NOT EXISTS "phuong_thuc_an" VARCHAR(20) DEFAULT 'manual';
        ALTER TABLE "nghiepvu_diemdanhhs" ADD COLUMN IF NOT EXISTS "phuong_thuc_ngu" VARCHAR(20) DEFAULT 'manual';
        ALTER TABLE "nghiepvu_diemdanhhs" ADD COLUMN IF NOT EXISTS "nguoi_diem_danh_id" INTEGER;
        ALTER TABLE "nghiepvu_diemdanhphong" ADD COLUMN IF NOT EXISTS "trang_thai_chot" VARCHAR(20) DEFAULT 'chua_chot';
        ALTER TABLE "nghiepvu_diemdanhphong" ADD COLUMN IF NOT EXISTS "ma_gv_chot_id" INTEGER;
        ALTER TABLE "nghiepvu_diemdanhphong" ADD COLUMN IF NOT EXISTS "ghi_chu_chot" TEXT;
      `).catch(err => {
        console.warn('Migration 001 columns warning:', err.message);
      });

      // 3. Đồng bộ sequences
      await sequelize.query(`
        SELECT setval('quanli_hocsinh_id_seq', COALESCE((SELECT MAX(id) FROM quanli_hocsinh), 1), true);
        SELECT setval('quanli_giaovien_id_seq', COALESCE((SELECT MAX(id) FROM quanli_giaovien), 1), true);
        SELECT setval('nghiepvu_phancongtrucgv_id_seq', COALESCE((SELECT MAX(id) FROM nghiepvu_phancongtrucgv), 1), true);
        SELECT setval('accounts_staffuser_id_seq', COALESCE((SELECT MAX(id) FROM accounts_staffuser), 1), true);
      `).catch(() => {});
    }
  },
  {
    id: '20260913_add_vsat_thuc_pham_to_baocaotruc',
    async up(sequelize) {
      await sequelize.query(`
        ALTER TABLE "nghiepvu_baocaotruc" ADD COLUMN IF NOT EXISTS "vsat_thuc_pham" TEXT;
      `).catch(() => {});
    }
  },
  {
    id: '20260914_add_ten_gv_truc_thay_to_phancongtrucgv',
    async up(sequelize) {
      await sequelize.query(`
        ALTER TABLE "nghiepvu_phancongtrucgv" ADD COLUMN IF NOT EXISTS "ten_gv_truc_thay" VARCHAR(255);
      `).catch(err => {
        console.warn('Migration 20260914_add_ten_gv_truc_thay warning:', err.message);
      });
    }
  },
  {
    id: '20260915_fix_ho_quan_thinh_to_ho_quang_thinh',
    async up(sequelize) {
      await sequelize.query(`
        UPDATE "nghiepvu_baocaotruc"
        SET "ho_ten_gv" = 'Hồ Quang Thịnh'
        WHERE "ho_ten_gv" ILIKE '%Quan Thịnh%';
      `).catch(err => {
        console.warn('Migration 20260915_fix_ho_quan_thinh_to_ho_quang_thinh warning:', err.message);
      });
    }
  },
  {
    id: '20260925_expand_ma_phong_to_10_chars',
    async up(sequelize) {
      await sequelize.query(`
        ALTER TABLE "quanli_phong" ALTER COLUMN "ma_phong" TYPE VARCHAR(10);
        ALTER TABLE "quanli_hocsinh" ALTER COLUMN "ma_phong_an_id" TYPE VARCHAR(10);
        ALTER TABLE "quanli_hocsinh" ALTER COLUMN "ma_phong_ngu_id" TYPE VARCHAR(10);
        ALTER TABLE "nghiepvu_diemdanh_draft" ALTER COLUMN "ma_phong_id" TYPE VARCHAR(10);
        ALTER TABLE "nghiepvu_diemdanhphong" ALTER COLUMN "ma_phong_id" TYPE VARCHAR(10);
        ALTER TABLE "nghiepvu_lichtruccodinh" ALTER COLUMN "ma_phong_id" TYPE VARCHAR(10);
        ALTER TABLE "nghiepvu_phancongtrucgv" ALTER COLUMN "ma_phong_id" TYPE VARCHAR(10);
        ALTER TABLE "quanli_phanbovatdung" ALTER COLUMN "phong_id" TYPE VARCHAR(10);
      `).catch(err => {
        console.warn('Migration 20260925_expand_ma_phong_to_10_chars warning:', err.message);
      });
    }
  },
  {
    id: '20260925_room_history_and_diemdanh_snapshot',
    async up(sequelize) {
      // 1. Tạo bảng quanli_lichsuphanphong
      await sequelize.query(`
        CREATE TABLE IF NOT EXISTS "quanli_lichsuphanphong" (
          "id" SERIAL PRIMARY KEY,
          "ma_hs_id" INTEGER NOT NULL REFERENCES "quanli_hocsinh"("id") ON DELETE CASCADE,
          "loai_phong" INTEGER NOT NULL,
          "ma_phong_id" VARCHAR(10) REFERENCES "quanli_phong"("ma_phong") ON DELETE SET NULL,
          "tu_ngay" DATE NOT NULL,
          "den_ngay" DATE,
          "ghi_chu" TEXT,
          "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS "idx_lspp_hs_loai" ON "quanli_lichsuphanphong"("ma_hs_id", "loai_phong", "tu_ngay");
        CREATE INDEX IF NOT EXISTS "idx_lspp_phong_loai" ON "quanli_lichsuphanphong"("ma_phong_id", "loai_phong", "tu_ngay", "den_ngay");
      `).catch(err => {
        console.warn('Migration 20260925_room_history_and_diemdanh_snapshot (table create) warning:', err.message);
      });

      // 2. Thêm cột snapshot ma_phong vào nghiepvu_diemdanhhs
      await sequelize.query(`
        ALTER TABLE "nghiepvu_diemdanhhs" ADD COLUMN IF NOT EXISTS "ma_phong_an_id" VARCHAR(10);
        ALTER TABLE "nghiepvu_diemdanhhs" ADD COLUMN IF NOT EXISTS "ma_phong_ngu_id" VARCHAR(10);
        CREATE INDEX IF NOT EXISTS "idx_ddhs_phong_an" ON "nghiepvu_diemdanhhs"("ma_phong_an_id", "ngay");
        CREATE INDEX IF NOT EXISTS "idx_ddhs_phong_ngu" ON "nghiepvu_diemdanhhs"("ma_phong_ngu_id", "ngay");
      `).catch(err => {
        console.warn('Migration 20260925_room_history_and_diemdanh_snapshot (columns) warning:', err.message);
      });

      // 3. Chốt lịch sử quá khứ (Backfill snapshot vào nghiepvu_diemdanhhs từ quanli_hocsinh)
      await sequelize.query(`
        UPDATE "nghiepvu_diemdanhhs" dd
        SET "ma_phong_an_id" = hs."ma_phong_an_id",
            "ma_phong_ngu_id" = hs."ma_phong_ngu_id"
        FROM "quanli_hocsinh" hs
        WHERE dd."ma_hs_id" = hs."id"
          AND (dd."ma_phong_an_id" IS NULL OR dd."ma_phong_ngu_id" IS NULL);
      `).catch(err => {
        console.warn('Migration 20260925_room_history_and_diemdanh_snapshot (backfill diemdanh) warning:', err.message);
      });

      // 4. Khởi tạo dữ liệu lịch sử phân phòng ban đầu vào quanli_lichsuphanphong
      await sequelize.query(`
        INSERT INTO "quanli_lichsuphanphong" ("ma_hs_id", "loai_phong", "ma_phong_id", "tu_ngay", "den_ngay", "ghi_chu")
        SELECT 
          id, 
          0, 
          ma_phong_an_id, 
          COALESCE(ngay_vao, '2026-08-01'::date), 
          NULL, 
          'Khởi tạo lịch sử phân phòng ăn ban đầu'
        FROM "quanli_hocsinh"
        WHERE ma_phong_an_id IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM "quanli_lichsuphanphong" 
            WHERE ma_hs_id = quanli_hocsinh.id AND loai_phong = 0
          );

        INSERT INTO "quanli_lichsuphanphong" ("ma_hs_id", "loai_phong", "ma_phong_id", "tu_ngay", "den_ngay", "ghi_chu")
        SELECT 
          id, 
          1, 
          ma_phong_ngu_id, 
          COALESCE(ngay_vao, '2026-08-01'::date), 
          NULL, 
          'Khởi tạo lịch sử phân phòng ngủ ban đầu'
        FROM "quanli_hocsinh"
        WHERE ma_phong_ngu_id IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM "quanli_lichsuphanphong" 
            WHERE ma_hs_id = quanli_hocsinh.id AND loai_phong = 1
          );
      `).catch(err => {
        console.warn('Migration 20260925_room_history_and_diemdanh_snapshot (backfill lichsu) warning:', err.message);
      });
    }
  },
  {
    id: '20260927_add_link_google_form_to_cauhinhhethong',
    async up(sequelize) {
      await sequelize.query(`
        ALTER TABLE "core_cauhinhhethong" ADD COLUMN IF NOT EXISTS "link_google_form" VARCHAR(500);
      `).catch(err => {
        console.warn('Migration 20260927_add_link_google_form_to_cauhinhhethong warning:', err.message);
      });
    }
  },
  {
    id: '20260928_add_performance_indexes',
    async up(sequelize) {
      await sequelize.query(`
        CREATE INDEX IF NOT EXISTS idx_diemdanhhs_ngay ON "nghiepvu_diemdanhhs" ("ngay");
        CREATE INDEX IF NOT EXISTS idx_diemdanhphong_ngay_loai ON "nghiepvu_diemdanhphong" ("ngay", "loai_truc");
        CREATE INDEX IF NOT EXISTS idx_hocsinh_phong_an_danghoc ON "quanli_hocsinh" ("ma_phong_an_id", "dang_hoc");
        CREATE INDEX IF NOT EXISTS idx_hocsinh_phong_ngu_danghoc ON "quanli_hocsinh" ("ma_phong_ngu_id", "dang_hoc");
        CREATE INDEX IF NOT EXISTS idx_phancongtrucgv_ngay_loai ON "nghiepvu_phancongtrucgv" ("ngay", "loai_truc");
        CREATE INDEX IF NOT EXISTS idx_diemdanhdraft_lookup ON "nghiepvu_diemdanhdraft" ("ngay", "loai_truc", "ma_phong_id");
        CREATE INDEX IF NOT EXISTS idx_baocaotruc_lookup ON "nghiepvu_baocaotruc" ("ngay", "ca_truc", "ma_phong");
      `).catch(err => {
        console.warn('Migration 20260928_add_performance_indexes warning:', err.message);
      });
    }
  },
  {
    id: '20260929_add_kytrucgv_and_thanhtoan_luonggv',
    async up(sequelize) {
      await sequelize.query(`
        CREATE TABLE IF NOT EXISTS "core_kytrucgv" (
          "id" SERIAL PRIMARY KEY,
          "ten_ky" VARCHAR(255) NOT NULL,
          "tu_ngay" DATE NOT NULL,
          "den_ngay" DATE,
          "trang_thai" VARCHAR(20) NOT NULL DEFAULT 'dang_dien_ra',
          "ngay_chot" TIMESTAMPTZ,
          "nguoi_chot_id" INTEGER REFERENCES "accounts_staffuser"("id") ON DELETE SET NULL,
          "nguoi_chot_ten" VARCHAR(255),
          "tong_so_gv" INTEGER DEFAULT 0,
          "tong_ca_an" INTEGER DEFAULT 0,
          "tong_ca_ngu" INTEGER DEFAULT 0,
          "tong_tien" NUMERIC(15, 2) DEFAULT 0,
          "ghi_chu" TEXT,
          "nam_hoc" VARCHAR(20) DEFAULT '2026-2027',
          "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS "idx_kytrucgv_dates" ON "core_kytrucgv" ("tu_ngay", "den_ngay");
        CREATE INDEX IF NOT EXISTS "idx_kytrucgv_trangthai" ON "core_kytrucgv" ("trang_thai");

        CREATE TABLE IF NOT EXISTS "core_thanhtoan_luonggv" (
          "id" SERIAL PRIMARY KEY,
          "ky_truc_id" INTEGER NOT NULL REFERENCES "core_kytrucgv"("id") ON DELETE CASCADE,
          "ma_gv_id" INTEGER REFERENCES "quanli_giaovien"("id") ON DELETE SET NULL,
          "ten_gv" VARCHAR(255) NOT NULL,
          "so_tien" NUMERIC(15, 2) NOT NULL,
          "ngay_thanh_toan" DATE NOT NULL DEFAULT CURRENT_DATE,
          "hinh_thuc" VARCHAR(50) DEFAULT 'chuyen_khoan',
          "nguoi_thao_tac_id" INTEGER REFERENCES "accounts_staffuser"("id") ON DELETE SET NULL,
          "nguoi_thao_tac_ten" VARCHAR(255),
          "ghi_chu" TEXT,
          "trang_thai" VARCHAR(20) NOT NULL DEFAULT 'thanh_cong',
          "ly_do_huy" TEXT,
          "ngay_huy" TIMESTAMPTZ,
          "nguoi_huy_ten" VARCHAR(255),
          "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS "idx_thanhtoan_ky" ON "core_thanhtoan_luonggv" ("ky_truc_id");
        CREATE INDEX IF NOT EXISTS "idx_thanhtoan_gv" ON "core_thanhtoan_luonggv" ("ma_gv_id");
        CREATE INDEX IF NOT EXISTS "idx_thanhtoan_trangthai" ON "core_thanhtoan_luonggv" ("trang_thai");

        INSERT INTO "core_kytrucgv" ("ten_ky", "tu_ngay", "den_ngay", "trang_thai", "nam_hoc", "created_at", "updated_at")
        SELECT 'Kỳ 1', '2026-09-07', NULL, 'dang_dien_ra', '2026-2027', NOW(), NOW()
        WHERE NOT EXISTS (SELECT 1 FROM "core_kytrucgv");
      `).catch(err => {
        console.warn('Migration 20260929_add_kytrucgv_and_thanhtoan_luonggv warning:', err.message);
      });
    }
  },
  {
    id: '20261006_add_phu_cap_columns_to_cauhinh',
    up: async (sequelize) => {
      await sequelize.query(`
        ALTER TABLE "core_cauhinhhethong" ADD COLUMN IF NOT EXISTS "phu_cap_truc_tbi" INTEGER DEFAULT 100000;
        ALTER TABLE "core_cauhinhhethong" ADD COLUMN IF NOT EXISTS "phu_cap_gs_ban_tru" INTEGER DEFAULT 250000;
        ALTER TABLE "core_cauhinhhethong" ADD COLUMN IF NOT EXISTS "phu_cap_gs_an" INTEGER DEFAULT 100000;
        ALTER TABLE "core_cauhinhhethong" ADD COLUMN IF NOT EXISTS "phu_cap_y_te" INTEGER DEFAULT 70000;
      `).catch(err => {
        console.warn('Migration 20261006_add_phu_cap_columns_to_cauhinh warning:', err.message);
      });
    }
  },
  {
    id: '20261007_ke_toan_tong_hop_chi_tra',
    up: async (sequelize) => {
      await sequelize.query(`
        CREATE TABLE IF NOT EXISTS "core_ke_toan_danh_muc_khoan_chi" (
          "id" SERIAL PRIMARY KEY,
          "ma_khoan_chi" VARCHAR(50) UNIQUE NOT NULL,
          "ten_khoan_chi" VARCHAR(255) NOT NULL,
          "loai_tinh" VARCHAR(30) NOT NULL DEFAULT 'truc_tiep',
          "don_gia_mac_dinh" NUMERIC(15, 2) DEFAULT 0,
          "tan_suat" VARCHAR(30) DEFAULT 'dinh_ky',
          "thu_tu_hien_thi" INTEGER DEFAULT 0,
          "kich_hoat" BOOLEAN DEFAULT true,
          "ghi_chu" TEXT,
          "created_at" TIMESTAMPTZ DEFAULT NOW(),
          "updated_at" TIMESTAMPTZ DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS "core_ke_toan_ky_tong_hop" (
          "id" SERIAL PRIMARY KEY,
          "ten_ky" VARCHAR(255) NOT NULL,
          "tu_ngay" DATE NOT NULL,
          "den_ngay" DATE NOT NULL,
          "ngay_lap" DATE DEFAULT CURRENT_DATE,
          "trang_thai" VARCHAR(20) DEFAULT 'nhap',
          "ngay_chot" TIMESTAMPTZ,
          "nguoi_chot_id" INTEGER,
          "nguoi_chot_ten" VARCHAR(255),
          "snapshot_cau_hinh" JSONB,
          "tong_so_nguoi" INTEGER DEFAULT 0,
          "tong_tien" NUMERIC(15, 2) DEFAULT 0,
          "tong_da_thanh_toan" NUMERIC(15, 2) DEFAULT 0,
          "ghi_chu" TEXT,
          "created_by_id" INTEGER,
          "created_by_name" VARCHAR(255),
          "created_at" TIMESTAMPTZ DEFAULT NOW(),
          "updated_at" TIMESTAMPTZ DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS "core_ke_toan_nguoi_nhan" (
          "id" SERIAL PRIMARY KEY,
          "ky_id" INTEGER NOT NULL REFERENCES "core_ke_toan_ky_tong_hop"("id") ON DELETE CASCADE,
          "nhan_su_id" INTEGER,
          "ma_dinh_danh" VARCHAR(50),
          "ho_ten" VARCHAR(255) NOT NULL,
          "so_tai_khoan" VARCHAR(50),
          "tong_tien" NUMERIC(15, 2) DEFAULT 0,
          "da_thanh_toan" NUMERIC(15, 2) DEFAULT 0,
          "trang_thai_tt" VARCHAR(20) DEFAULT 'chua_chi',
          "ghi_chu" TEXT,
          "stt" INTEGER DEFAULT 0,
          "created_at" TIMESTAMPTZ DEFAULT NOW(),
          "updated_at" TIMESTAMPTZ DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS "core_ke_toan_chi_tiet_khoan_chi" (
          "id" SERIAL PRIMARY KEY,
          "nguoi_nhan_id" INTEGER NOT NULL REFERENCES "core_ke_toan_nguoi_nhan"("id") ON DELETE CASCADE,
          "ky_id" INTEGER NOT NULL REFERENCES "core_ke_toan_ky_tong_hop"("id") ON DELETE CASCADE,
          "khoan_chi_id" INTEGER REFERENCES "core_ke_toan_danh_muc_khoan_chi"("id") ON DELETE SET NULL,
          "ma_khoan_chi" VARCHAR(50) NOT NULL,
          "loai_tinh" VARCHAR(30),
          "so_ngay" NUMERIC(8, 2) DEFAULT 0,
          "don_gia" NUMERIC(15, 2) DEFAULT 0,
          "tien_nguon" NUMERIC(15, 2) DEFAULT 0,
          "tien_nhap" NUMERIC(15, 2) DEFAULT 0,
          "tien_dieu_chinh" NUMERIC(15, 2) DEFAULT 0,
          "ly_do_dieu_chinh" TEXT,
          "thanh_tien" NUMERIC(15, 2) DEFAULT 0,
          "nguon_cap_nhat" VARCHAR(50) DEFAULT 'manual',
          "ghi_chu" TEXT,
          "created_at" TIMESTAMPTZ DEFAULT NOW(),
          "updated_at" TIMESTAMPTZ DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS "core_ke_toan_thanh_toan_chi_tiet" (
          "id" SERIAL PRIMARY KEY,
          "ky_id" INTEGER NOT NULL REFERENCES "core_ke_toan_ky_tong_hop"("id") ON DELETE CASCADE,
          "nguoi_nhan_id" INTEGER NOT NULL REFERENCES "core_ke_toan_nguoi_nhan"("id") ON DELETE CASCADE,
          "so_tien" NUMERIC(15, 2) NOT NULL,
          "ngay_chi" DATE NOT NULL,
          "hinh_thuc" VARCHAR(50) DEFAULT 'chuyen_khoan',
          "so_chung_tu" VARCHAR(100),
          "nguoi_thao_tac_id" INTEGER,
          "nguoi_thao_tac_ten" VARCHAR(255),
          "ghi_chu" TEXT,
          "created_at" TIMESTAMPTZ DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS "core_ke_toan_lich_su_thiet_lap" (
          "id" SERIAL PRIMARY KEY,
          "hanh_dong" VARCHAR(100) NOT NULL,
          "noi_dung" TEXT NOT NULL,
          "nguoi_thao_tac_id" INTEGER,
          "nguoi_thao_tac_ten" VARCHAR(255) NOT NULL,
          "chuc_vu" VARCHAR(50) DEFAULT 'Kế toán',
          "created_at" TIMESTAMPTZ DEFAULT NOW()
        );

        CREATE INDEX IF NOT EXISTS "idx_kt_nguoi_nhan_ky" ON "core_ke_toan_nguoi_nhan" ("ky_id");
        CREATE INDEX IF NOT EXISTS "idx_kt_chi_tiet_nguoi_nhan" ON "core_ke_toan_chi_tiet_khoan_chi" ("nguoi_nhan_id");
        CREATE INDEX IF NOT EXISTS "idx_kt_chi_tiet_ky" ON "core_ke_toan_chi_tiet_khoan_chi" ("ky_id");
        CREATE INDEX IF NOT EXISTS "idx_kt_thanh_toan_ky" ON "core_ke_toan_thanh_toan_chi_tiet" ("ky_id");
        CREATE INDEX IF NOT EXISTS "idx_kt_thanh_toan_nn" ON "core_ke_toan_thanh_toan_chi_tiet" ("nguoi_nhan_id");

        INSERT INTO "core_ke_toan_danh_muc_khoan_chi" ("ma_khoan_chi", "ten_khoan_chi", "loai_tinh", "don_gia_mac_dinh", "tan_suat", "thu_tu_hien_thi", "kich_hoat", "ghi_chu")
        VALUES
          ('truc_phong', 'Trực phòng', 'nguon_truc_ngu', 180000, 'dinh_ky', 1, true, 'Lấy tiền từ chức năng trực ngủ hiện có'),
          ('vs_bv', 'Trực vệ sinh và bảo vệ', 'truc_tiep', 0, 'dinh_ky', 2, true, 'Nhập số tiền trực tiếp'),
          ('tiep_nhan_vd', 'Nhắn tin, tiếp nhận vật dụng, vệ sinh vật dụng', 'truc_tiep', 0, 'dinh_ky', 3, true, 'Nhập số tiền trực tiếp'),
          ('y_te', 'Y tế', 'so_ngay_don_gia', 70000, 'dinh_ky', 4, true, 'Số ngày × 70.000đ'),
          ('bt_an', 'Bán trú ăn / kiểm tra ATVSTP', 'nguon_truc_an', 100000, 'dinh_ky', 5, true, 'Lấy tiền từ chức năng trực ăn hiện có'),
          ('cap_nhat_tt', 'Cập nhật thông tin bán trú ăn, ngủ và kiểm tra vệ sinh cuối buổi', 'truc_tiep', 0, 'dinh_ky', 6, true, 'Nhập số tiền trực tiếp'),
          ('thiet_bi', 'Trực thiết bị', 'so_ngay_don_gia', 100000, 'dinh_ky', 7, true, 'Số ngày × 100.000đ'),
          ('gs_an', 'Trực kiểm tra, giám sát ăn bán trú', 'so_ngay_don_gia', 100000, 'dinh_ky', 8, true, 'Số ngày × 100.000đ'),
          ('gs_ban_tru', 'Trực giám sát bán trú', 'so_ngay_don_gia', 250000, 'dinh_ky', 9, true, 'Số ngày × 250.000đ')
        ON CONFLICT ("ma_khoan_chi") DO NOTHING;
      `).catch(err => {
        console.warn('Migration 20261007_ke_toan_tong_hop_chi_tra warning:', err.message);
      });
    }
  },
  {
    id: '20261007_update_tiep_nhan_vd_dinh_ky',
    up: async (sequelize) => {
      await sequelize.query(`
        UPDATE "core_ke_toan_danh_muc_khoan_chi"
        SET "ten_khoan_chi" = 'Nhắn tin, tiếp nhận và vệ sinh vật dụng',
            "tan_suat" = 'dinh_ky',
            "ghi_chu" = 'Nhắn tin, tiếp nhận và vệ sinh vật dụng (định kỳ hàng tháng)'
        WHERE "ma_khoan_chi" = 'tiep_nhan_vd';
      `).catch(err => {
        console.warn('Migration 20261007_update_tiep_nhan_vd_dinh_ky warning:', err.message);
      });
    }
  },
  {
    id: '20261007_add_tan_suat_to_chi_tiet_khoan_chi',
    up: async (sequelize) => {
      await sequelize.query(`
        ALTER TABLE "core_ke_toan_chi_tiet_khoan_chi"
        ADD COLUMN IF NOT EXISTS "tan_suat" VARCHAR(30) DEFAULT 'dinh_ky';
      `).catch(err => {
        console.warn('Migration 20261007_add_tan_suat_to_chi_tiet_khoan_chi warning:', err.message);
      });

      await sequelize.query(`
        UPDATE "core_ke_toan_chi_tiet_khoan_chi" ct
        SET "tan_suat" = dm."tan_suat"
        FROM "core_ke_toan_danh_muc_khoan_chi" dm
        WHERE ct."ma_khoan_chi" = dm."ma_khoan_chi"
          AND ct."tan_suat" IS NULL;
      `).catch(() => {});
    }
  },
  {
    id: '20261007_set_thien_thanh_mot_lan',
    up: async (sequelize) => {
      await sequelize.query(`
        UPDATE "core_ke_toan_chi_tiet_khoan_chi"
        SET "tan_suat" = 'mot_lan'
        WHERE "ma_khoan_chi" IN ('tiep_nhan_vd', 'cap_nhat_tt')
          AND "nguoi_nhan_id" IN (
            SELECT "id" FROM "core_ke_toan_nguoi_nhan"
            WHERE "ho_ten" ILIKE '%Thiên Thanh%' OR "ho_ten" ILIKE '%Tuyết Lan%'
          );
      `).catch(err => {
        console.warn('Migration 20261007_set_thien_thanh_mot_lan warning:', err.message);
      });
    }
  },
  {
    id: '20261109_add_khung_gio_diemdanh_to_cauhinh',
    up: async (sequelize) => {
      await sequelize.query(`
        ALTER TABLE "core_cauhinhhethong" ADD COLUMN IF NOT EXISTS "gio_bat_dau_an" VARCHAR(10) DEFAULT '10:55';
        ALTER TABLE "core_cauhinhhethong" ADD COLUMN IF NOT EXISTS "gio_ket_thuc_an" VARCHAR(10) DEFAULT '11:30';
        ALTER TABLE "core_cauhinhhethong" ADD COLUMN IF NOT EXISTS "gio_bat_dau_ngu" VARCHAR(10) DEFAULT '11:20';
        ALTER TABLE "core_cauhinhhethong" ADD COLUMN IF NOT EXISTS "gio_ket_thuc_ngu" VARCHAR(10) DEFAULT '12:00';
        UPDATE "core_cauhinhhethong"
        SET "gio_bat_dau_an" = COALESCE("gio_bat_dau_an", '10:55'),
            "gio_ket_thuc_an" = COALESCE("gio_ket_thuc_an", '11:30'),
            "gio_bat_dau_ngu" = COALESCE("gio_bat_dau_ngu", '11:20'),
            "gio_ket_thuc_ngu" = COALESCE("gio_ket_thuc_ngu", '12:00')
        WHERE "id" = 1;
      `).catch(err => {
        console.warn('Migration 20261109_add_khung_gio_diemdanh_to_cauhinh warning:', err.message);
      });
    }
  },
  {
    id: '20261123_add_thucdon_tables',
    up: async (sequelize) => {
      await sequelize.query(`
        CREATE TABLE IF NOT EXISTS "core_thucdon" (
          "ngay" DATE PRIMARY KEY,
          "mon_man" TEXT,
          "mon_xao" TEXT,
          "mon_canh" TEXT,
          "trang_mieng" TEXT,
          "ghi_chu" TEXT,
          "hinh_anh" TEXT,
          "nguoi_cap_nhat_id" INTEGER REFERENCES "accounts_staffuser"("id") ON DELETE SET NULL,
          "nguoi_cap_nhat_ten" VARCHAR(255),
          "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS "core_thucdon_tuan" (
          "tuan" DATE PRIMARY KEY,
          "tieu_de" VARCHAR(255),
          "hinh_anh" TEXT,
          "ghi_chu" TEXT,
          "nguoi_cap_nhat_id" INTEGER REFERENCES "accounts_staffuser"("id") ON DELETE SET NULL,
          "nguoi_cap_nhat_ten" VARCHAR(255),
          "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `).catch(err => {
        console.warn('Migration 20261123_add_thucdon_tables warning:', err.message);
      });
    }
  },
  {
    id: '20261123_update_thucdon_mon_phu_loai_bua',
    up: async (sequelize) => {
      await sequelize.query(`
        ALTER TABLE "core_thucdon" ADD COLUMN IF NOT EXISTS "mon_phu" TEXT;
        ALTER TABLE "core_thucdon" ADD COLUMN IF NOT EXISTS "loai_bua" VARCHAR(20) NOT NULL DEFAULT 'com';
      `).catch(err => {
        console.warn('Migration 20261123_update_thucdon_mon_phu_loai_bua warning:', err.message);
      });
    }
  },
  {
    id: '20261201_add_school_transition_to_cauhinh',
    up: async (sequelize) => {
      await sequelize.query(`
        ALTER TABLE "core_cauhinhhethong" ADD COLUMN IF NOT EXISTS "ngay_ap_dung_ten_moi" DATE DEFAULT '2026-12-01';
        ALTER TABLE "core_cauhinhhethong" ADD COLUMN IF NOT EXISTS "ten_truong_moi" VARCHAR(255) DEFAULT 'Trường THCS và THPT Lê Thị Hồng Gấm';
        ALTER TABLE "core_cauhinhhethong" ADD COLUMN IF NOT EXISTS "chuc_vu_ky_moi" VARCHAR(100) DEFAULT 'Phó Hiệu Trưởng';
        ALTER TABLE "core_cauhinhhethong" ADD COLUMN IF NOT EXISTS "nguoi_ky_moi" VARCHAR(100) DEFAULT 'Huỳnh Đức Vịnh';
        ALTER TABLE "core_cauhinhhethong" ADD COLUMN IF NOT EXISTS "dia_chi_truong" VARCHAR(300) DEFAULT '147 Pasteur, Phường Xuân Hòa, TP. Hồ Chí Minh';
        ALTER TABLE "core_cauhinhhethong" ADD COLUMN IF NOT EXISTS "ma_so_thue" VARCHAR(50) DEFAULT '0305777633';

        UPDATE "core_cauhinhhethong"
        SET "ngay_ap_dung_ten_moi" = COALESCE("ngay_ap_dung_ten_moi", '2026-12-01'),
            "ten_truong_moi" = COALESCE(NULLIF(TRIM("ten_truong_moi"), ''), 'Trường THCS và THPT Lê Thị Hồng Gấm'),
            "chuc_vu_ky_moi" = COALESCE(NULLIF(TRIM("chuc_vu_ky_moi"), ''), 'Phó Hiệu Trưởng'),
            "nguoi_ky_moi" = COALESCE(NULLIF(TRIM("nguoi_ky_moi"), ''), 'Huỳnh Đức Vịnh'),
            "dia_chi_truong" = COALESCE(NULLIF(TRIM("dia_chi_truong"), ''), '147 Pasteur, Phường Xuân Hòa, TP. Hồ Chí Minh'),
            "ma_so_thue" = COALESCE(NULLIF(TRIM("ma_so_thue"), ''), '0305777633')
        WHERE "id" = 1;
      `).catch(err => {
        console.warn('Migration 20261201_add_school_transition_to_cauhinh warning:', err.message);
      });
    }
  },
  {
    id: '20261204_add_duoc_chon_to_chi_tiet_khoan_chi',
    up: async (sequelize) => {
      await sequelize.query(`
        ALTER TABLE "core_ke_toan_chi_tiet_khoan_chi"
        ADD COLUMN IF NOT EXISTS "duoc_chon" BOOLEAN NOT NULL DEFAULT true;
      `).catch(err => {
        console.warn('Migration 20261204_add_duoc_chon_to_chi_tiet_khoan_chi warning:', err.message);
      });
    }
  },
  {
    id: '20261205_create_diem_danh_y_te',
    up: async (sequelize) => {
      await sequelize.query(`
        CREATE TABLE IF NOT EXISTS "nghiepvu_diemdanh_y_te" (
          "id" SERIAL PRIMARY KEY,
          "ma_gv_id" INTEGER REFERENCES "quanli_giaovien"("id") ON DELETE SET NULL,
          "ho_ten" VARCHAR(150) NOT NULL DEFAULT 'Mai Quỳnh Châu',
          "ngay" DATE NOT NULL UNIQUE,
          "co_mat" BOOLEAN NOT NULL DEFAULT true,
          "ghi_chu" TEXT DEFAULT '',
          "nguoi_cap_nhat_id" INTEGER REFERENCES "accounts_staffuser"("id") ON DELETE SET NULL,
          "ngay_cap_nhat" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE UNIQUE INDEX IF NOT EXISTS "idx_nghiepvu_diemdanh_y_te_ngay"
          ON "nghiepvu_diemdanh_y_te" ("ngay");
      `).catch(err => {
        console.warn('Migration 20261205_create_diem_danh_y_te warning:', err.message);
      });
    }
  },
  {
    id: '20261205_add_loai_cong_tac_to_diemdanh_y_te',
    up: async (sequelize) => {
      await sequelize.query(`
        ALTER TABLE "nghiepvu_diemdanh_y_te"
        ADD COLUMN IF NOT EXISTS "loai_cong_tac" VARCHAR(30) NOT NULL DEFAULT 'y_te';

        ALTER TABLE "nghiepvu_diemdanh_y_te"
        DROP CONSTRAINT IF EXISTS "nghiepvu_diemdanh_y_te_ngay_key";

        DROP INDEX IF EXISTS "idx_nghiepvu_diemdanh_y_te_ngay";

        CREATE UNIQUE INDEX IF NOT EXISTS "idx_nghiepvu_diemdanh_y_te_ngay_loai"
          ON "nghiepvu_diemdanh_y_te" ("ngay", "loai_cong_tac");
      `).catch(err => {
        console.warn('Migration 20261205_add_loai_cong_tac_to_diemdanh_y_te warning:', err.message);
      });
    }
  },
  {
    id: '20261205_drop_thutien_bantru_and_khoa_ky',
    up: async (sequelize) => {
      await sequelize.query(`
        DROP TABLE IF EXISTS "nghiepvu_thutien_bantru" CASCADE;
        ALTER TABLE "core_cauhinh_dot_thanhtoan" DROP COLUMN IF EXISTS "is_khoa";
      `).catch(err => {
        console.warn('Migration 20261205_drop_thutien_bantru_and_khoa_ky warning:', err.message);
      });
    }
  },
  {
    id: '20261205_create_ke_toan_doanh_thu_bql_gvcn',
    up: async (sequelize) => {
      await sequelize.query(`
        CREATE TABLE IF NOT EXISTS "core_ke_toan_doanh_thu_nam_hoc" (
          "id" SERIAL PRIMARY KEY,
          "nam_hoc" VARCHAR(20) UNIQUE NOT NULL,
          "don_gia_ban_tru" NUMERIC(15, 2) NOT NULL DEFAULT 250000,
          "ty_le_qlbt" NUMERIC(5, 2) NOT NULL DEFAULT 35,
          "ty_le_thue" NUMERIC(5, 2) NOT NULL DEFAULT 2,
          "phu_cap_gvcn_co_dinh" NUMERIC(15, 2) NOT NULL DEFAULT 300000,
          "phu_cap_gvcn_moi_hs" NUMERIC(15, 2) NOT NULL DEFAULT 10000,
          "ton_dau" NUMERIC(15, 2) NOT NULL DEFAULT 0,
          "ghi_chu" TEXT,
          "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS "core_ke_toan_doanh_thu_thang" (
          "id" SERIAL PRIMARY KEY,
          "nam_hoc" VARCHAR(20) NOT NULL,
          "thang" INTEGER NOT NULL,
          "nam" INTEGER NOT NULL,
          "tien_thu_thuc_te" NUMERIC(15, 2) NOT NULL DEFAULT 0,
          "chi_khac" NUMERIC(15, 2) NOT NULL DEFAULT 0,
          "ghi_chu" TEXT DEFAULT '',
          "nguoi_cap_nhat_id" INTEGER,
          "nguoi_cap_nhat_ten" VARCHAR(255),
          "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE ("nam_hoc", "nam", "thang")
        );

        CREATE TABLE IF NOT EXISTS "core_ke_toan_bql_thanh_vien" (
          "id" SERIAL PRIMARY KEY,
          "nam_hoc" VARCHAR(20) NOT NULL,
          "thang" INTEGER NOT NULL,
          "nam" INTEGER NOT NULL,
          "stt" INTEGER NOT NULL DEFAULT 1,
          "nhan_su_id" INTEGER,
          "ho_ten" VARCHAR(150) NOT NULL,
          "nhiem_vu" VARCHAR(100) NOT NULL DEFAULT '',
          "he_so" NUMERIC(8, 2) NOT NULL DEFAULT 0.5,
          "dieu_chinh_lam_tron" NUMERIC(10, 2) NOT NULL DEFAULT 0,
          "so_tai_khoan" VARCHAR(50) DEFAULT '',
          "ghi_chu" TEXT DEFAULT '',
          "kich_hoat" BOOLEAN NOT NULL DEFAULT true,
          "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS "idx_kt_bql_ym" ON "core_ke_toan_bql_thanh_vien" ("nam_hoc", "nam", "thang");

        CREATE TABLE IF NOT EXISTS "core_ke_toan_gvcn_lop" (
          "id" SERIAL PRIMARY KEY,
          "nam_hoc" VARCHAR(20) NOT NULL,
          "thang" INTEGER NOT NULL,
          "nam" INTEGER NOT NULL,
          "stt" INTEGER NOT NULL DEFAULT 1,
          "lop" VARCHAR(20) NOT NULL,
          "nhan_su_id" INTEGER,
          "ho_ten" VARCHAR(150) NOT NULL DEFAULT '',
          "phu_cap_co_dinh" NUMERIC(15, 2),
          "so_hs_override" INTEGER,
          "so_tai_khoan" VARCHAR(50) DEFAULT '',
          "ghi_chu" TEXT DEFAULT '',
          "kich_hoat" BOOLEAN NOT NULL DEFAULT true,
          "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE ("nam_hoc", "nam", "thang", "lop")
        );
      `).catch(err => {
        console.warn('Migration 20261205_create_ke_toan_doanh_thu_bql_gvcn warning:', err.message);
      });
    }
  },
  {
    id: '20261205_add_thuc_thu_vat_dung_dien_nuoc_to_doanh_thu_thang',
    up: async (sequelize) => {
      await sequelize.query(`
        ALTER TABLE "core_ke_toan_doanh_thu_thang"
          ADD COLUMN IF NOT EXISTS "so_hs_thuc_thu" INTEGER NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS "chi_vat_dung_vs" NUMERIC(15, 2) NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS "chi_dien_nuoc" NUMERIC(15, 2) NOT NULL DEFAULT 0;

        UPDATE "core_ke_toan_doanh_thu_thang"
          SET "chi_vat_dung_vs" = "chi_khac"
          WHERE "chi_vat_dung_vs" = 0 AND "chi_dien_nuoc" = 0 AND "chi_khac" > 0;
      `).catch(err => {
        console.warn('Migration 20261205_add_thuc_thu_vat_dung_dien_nuoc_to_doanh_thu_thang warning:', err.message);
      });
    }
  },
  {
    id: '20261205_seed_gvcn_2026_2027_bank_accounts',
    up: async (sequelize) => {
      try {
        const { DEFAULT_GVCN_2026_2027 } = require('../utils/doanhThuBanTru');
        for (const item of DEFAULT_GVCN_2026_2027) {
          await sequelize.query(
            `UPDATE "core_ke_toan_gvcn_lop"
             SET "ho_ten" = :ho_ten, "so_tai_khoan" = :stk, "updated_at" = NOW()
             WHERE "nam_hoc" = '2026-2027' AND "lop" = :lop;`,
            {
              replacements: {
                ho_ten: item.ho_ten,
                stk: item.so_tai_khoan,
                lop: item.lop,
              },
            }
          );
        }
      } catch (err) {
        console.warn('Migration 20261205_seed_gvcn_2026_2027_bank_accounts warning:', err.message);
      }
    }
  },
  {
    id: '20261206_sync_gvcn_2026_2027_bank_accounts_v2',
    up: async (sequelize) => {
      try {
        const { DEFAULT_GVCN_2026_2027 } = require('../utils/doanhThuBanTru');
        for (const item of DEFAULT_GVCN_2026_2027) {
          await sequelize.query(
            `UPDATE "core_ke_toan_gvcn_lop"
             SET "ho_ten" = :ho_ten, "so_tai_khoan" = :stk, "updated_at" = NOW()
             WHERE "nam_hoc" = '2026-2027' AND "lop" = :lop;`,
            {
              replacements: {
                ho_ten: item.ho_ten,
                stk: item.so_tai_khoan,
                lop: item.lop,
              },
            }
          );
        }
      } catch (err) {
        console.warn('Migration 20261206_sync_gvcn_2026_2027_bank_accounts_v2 warning:', err.message);
      }
    }
  },
  {
    id: '20261206_create_ke_toan_kinh_phi_hoat_dong',
    up: async (sequelize) => {
      await sequelize.query(`
        CREATE TABLE IF NOT EXISTS "core_ke_toan_kinh_phi_ky" (
          "id" SERIAL PRIMARY KEY,
          "nam_hoc" VARCHAR(20) NOT NULL,
          "loai_hoat_dong" VARCHAR(30) NOT NULL,
          "ten_dot" VARCHAR(255) NOT NULL,
          "thang" INTEGER,
          "nam" INTEGER,
          "tu_ngay" DATE,
          "den_ngay" DATE,
          "don_gia" NUMERIC(15,2) NOT NULL DEFAULT 0,
          "ty_le_trich" NUMERIC(7,4) NOT NULL DEFAULT 0,
          "ty_le_hoa_don" NUMERIC(7,4) NOT NULL DEFAULT 0,
          "ty_le_thue_tndn" NUMERIC(7,4) NOT NULL DEFAULT 2,
          "ty_le_csvc" NUMERIC(7,4) NOT NULL DEFAULT 5,
          "tien_to_truong" NUMERIC(15,2) NOT NULL DEFAULT 500000,
          "tien_gvcn" NUMERIC(15,2) NOT NULL DEFAULT 4200000,
          "trang_thai" VARCHAR(20) NOT NULL DEFAULT 'nhap',
          "ngay_chot" TIMESTAMPTZ,
          "nguoi_chot_id" INTEGER,
          "nguoi_chot_ten" VARCHAR(255),
          "ghi_chu" TEXT,
          "created_by_id" INTEGER,
          "created_by_name" VARCHAR(255),
          "updated_by_id" INTEGER,
          "updated_by_name" VARCHAR(255),
          "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          CHECK ("loai_hoat_dong" IN ('bong_ban', 'tieng_anh')),
          CHECK ("trang_thai" IN ('nhap', 'da_chot'))
        );
        CREATE INDEX IF NOT EXISTS "idx_kt_kphd_ky_filter"
          ON "core_ke_toan_kinh_phi_ky" ("nam_hoc", "loai_hoat_dong", "nam", "thang");

        CREATE TABLE IF NOT EXISTS "core_ke_toan_kinh_phi_khoan_thu" (
          "id" SERIAL PRIMARY KEY,
          "ky_id" INTEGER NOT NULL REFERENCES "core_ke_toan_kinh_phi_ky"("id") ON DELETE CASCADE,
          "ma_hoc_sinh" VARCHAR(50) NOT NULL,
          "ho_ten" VARCHAR(255) NOT NULL,
          "lop" VARCHAR(30),
          "ngay_thu" DATE NOT NULL,
          "so_chung_tu" VARCHAR(100),
          "so_tien" NUMERIC(15,2) NOT NULL,
          "hinh_thuc_thu" VARCHAR(100),
          "nguon_file" VARCHAR(255),
          "nguon_sheet" VARCHAR(255),
          "dong_nguon" INTEGER,
          "chu_ky_nguon" VARCHAR(64) NOT NULL,
          "ghi_chu" TEXT,
          "created_by_id" INTEGER,
          "created_by_name" VARCHAR(255),
          "updated_by_id" INTEGER,
          "updated_by_name" VARCHAR(255),
          "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE ("ky_id", "chu_ky_nguon")
        );
        CREATE INDEX IF NOT EXISTS "idx_kt_kphd_thu_hs" ON "core_ke_toan_kinh_phi_khoan_thu" ("ky_id", "ma_hoc_sinh");
        CREATE INDEX IF NOT EXISTS "idx_kt_kphd_thu_ngay" ON "core_ke_toan_kinh_phi_khoan_thu" ("ngay_thu");

        CREATE TABLE IF NOT EXISTS "core_ke_toan_kinh_phi_bang_chi" (
          "id" SERIAL PRIMARY KEY,
          "ky_id" INTEGER NOT NULL REFERENCES "core_ke_toan_kinh_phi_ky"("id") ON DELETE CASCADE,
          "loai_bang" VARCHAR(30) NOT NULL DEFAULT 'bql',
          "ten_bang" VARCHAR(500) NOT NULL,
          "ngay_lap" DATE,
          "trang_thai" VARCHAR(20) NOT NULL DEFAULT 'nhap',
          "tong_tien" NUMERIC(15,2) NOT NULL DEFAULT 0,
          "ghi_chu" TEXT,
          "ngay_chot" TIMESTAMPTZ,
          "nguoi_chot_id" INTEGER,
          "nguoi_chot_ten" VARCHAR(255),
          "created_by_id" INTEGER,
          "created_by_name" VARCHAR(255),
          "updated_by_id" INTEGER,
          "updated_by_name" VARCHAR(255),
          "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          CHECK ("loai_bang" IN ('bql', 'to_truong', 'khac')),
          CHECK ("trang_thai" IN ('nhap', 'da_chot'))
        );
        CREATE INDEX IF NOT EXISTS "idx_kt_kphd_bang_chi" ON "core_ke_toan_kinh_phi_bang_chi" ("ky_id", "loai_bang");

        CREATE TABLE IF NOT EXISTS "core_ke_toan_kinh_phi_nguoi_nhan" (
          "id" SERIAL PRIMARY KEY,
          "bang_chi_id" INTEGER NOT NULL REFERENCES "core_ke_toan_kinh_phi_bang_chi"("id") ON DELETE CASCADE,
          "stt" INTEGER NOT NULL DEFAULT 1,
          "ma_nhan_su" VARCHAR(50),
          "ho_ten" VARCHAR(255) NOT NULL,
          "nhiem_vu" VARCHAR(255),
          "so_tai_khoan" VARCHAR(100),
          "he_so" NUMERIC(10,4) NOT NULL DEFAULT 0,
          "ngay_cong_chuan" NUMERIC(10,2),
          "ngay_huong" NUMERIC(10,2),
          "tien_dieu_chinh" NUMERIC(15,2) NOT NULL DEFAULT 0,
          "so_tien" NUMERIC(15,2) NOT NULL DEFAULT 0,
          "ghi_chu" TEXT,
          "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS "idx_kt_kphd_nguoi_nhan" ON "core_ke_toan_kinh_phi_nguoi_nhan" ("bang_chi_id", "stt");
      `).catch(err => {
        console.warn('Migration 20261206_create_ke_toan_kinh_phi_hoat_dong warning:', err.message);
      });
    }
  },
  {
    id: '20261207_create_ke_toan_kinh_phi_thiet_lap',
    up: async (sequelize) => {
      await sequelize.query(`
        CREATE TABLE IF NOT EXISTS "core_ke_toan_kinh_phi_thiet_lap" (
          "id" SERIAL PRIMARY KEY,
          "nam_hoc" VARCHAR(20) NOT NULL,
          "loai_hoat_dong" VARCHAR(30) NOT NULL,
          "don_gia" NUMERIC(15,2) NOT NULL DEFAULT 90000,
          "ty_le_trich" NUMERIC(7,4) NOT NULL DEFAULT 17,
          "ty_le_hoa_don" NUMERIC(7,4) NOT NULL DEFAULT 83,
          "ty_le_thue_tndn" NUMERIC(7,4) NOT NULL DEFAULT 2,
          "ty_le_csvc" NUMERIC(7,4) NOT NULL DEFAULT 5,
          "tien_to_truong" NUMERIC(15,2) NOT NULL DEFAULT 500000,
          "tien_gvcn" NUMERIC(15,2) NOT NULL DEFAULT 4200000,
          "updated_by_id" INTEGER,
          "updated_by_name" VARCHAR(255),
          "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE ("nam_hoc", "loai_hoat_dong"),
          CHECK ("loai_hoat_dong" IN ('bong_ban', 'tieng_anh'))
        );
      `).catch(err => {
        console.warn('Migration 20261207_create_ke_toan_kinh_phi_thiet_lap warning:', err.message);
      });
    }
  },
  {
    id: '20261207_add_slhs_and_ngay_hd_to_kinh_phi_ky',
    up: async (sequelize) => {
      await sequelize.query(`
        ALTER TABLE "core_ke_toan_kinh_phi_ky"
          ADD COLUMN IF NOT EXISTS "so_hs_thu_cong" INTEGER NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS "ngay_hoa_don" DATE;
      `).catch(err => {
        console.warn('Migration 20261207_add_slhs_and_ngay_hd_to_kinh_phi_ky warning:', err.message);
      });
    }
  },
  {
    id: '20261207_add_excel_fields_to_kinh_phi',
    up: async (sequelize) => {
      await sequelize.query(`
        ALTER TABLE "core_ke_toan_kinh_phi_ky"
          ADD COLUMN IF NOT EXISTS "ky_quyet_toan" INTEGER,
          ADD COLUMN IF NOT EXISTS "dot_thu" INTEGER NOT NULL DEFAULT 1;
        ALTER TABLE "core_ke_toan_kinh_phi_thiet_lap"
          ADD COLUMN IF NOT EXISTS "so_lop_gvcn" INTEGER NOT NULL DEFAULT 28,
          ADD COLUMN IF NOT EXISTS "muc_gvcn_lop" NUMERIC(15,2) NOT NULL DEFAULT 150000;
      `).catch(err => {
        console.warn('Migration 20261207_add_excel_fields_to_kinh_phi warning:', err.message);
      });
    }
  },
  {
    id: '20261207_add_slhs_and_ngay_hd_to_kinh_phi_ky',
    up: async (sequelize) => {
      await sequelize.query(`
        ALTER TABLE "core_ke_toan_kinh_phi_ky"
          ADD COLUMN IF NOT EXISTS "so_hs_thu_cong" INTEGER NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS "ngay_hoa_don" DATE;
      `).catch(err => {
        console.warn('Migration 20261207_add_slhs_and_ngay_hd_to_kinh_phi_ky warning:', err.message);
      });
    }
  },
  {
    id: '20261207_add_excel_fields_to_kinh_phi',
    up: async (sequelize) => {
      await sequelize.query(`
        ALTER TABLE "core_ke_toan_kinh_phi_ky"
          ADD COLUMN IF NOT EXISTS "ky_quyet_toan" INTEGER,
          ADD COLUMN IF NOT EXISTS "dot_thu" INTEGER NOT NULL DEFAULT 1;
        ALTER TABLE "core_ke_toan_kinh_phi_thiet_lap"
          ADD COLUMN IF NOT EXISTS "so_lop_gvcn" INTEGER NOT NULL DEFAULT 28,
          ADD COLUMN IF NOT EXISTS "muc_gvcn_lop" NUMERIC(15,2) NOT NULL DEFAULT 150000;
      `).catch(err => {
        console.warn('Migration 20261207_add_excel_fields_to_kinh_phi warning:', err.message);
      });
    }
  },
  {
    id: '20261207_add_danh_sach_ky_id_to_bang_chi',
    up: async (sequelize) => {
      await sequelize.query(`
        ALTER TABLE "core_ke_toan_kinh_phi_bang_chi"
          ADD COLUMN IF NOT EXISTS "danh_sach_ky_id" JSONB;
      `).catch(err => {
        console.warn('Migration 20261207_add_danh_sach_ky_id_to_bang_chi warning:', err.message);
      });
    }
  }
];

async function runMigrations(sequelize, models = {}) {
  // Tạo bảng _schema_migrations nếu chưa có
  await sequelize.query(`
    CREATE TABLE IF NOT EXISTS "_schema_migrations" (
      "id" VARCHAR(255) PRIMARY KEY,
      "applied_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const [appliedRows] = await sequelize.query(`SELECT id FROM "_schema_migrations";`);
  const appliedSet = new Set(appliedRows.map(r => r.id));

  for (const m of migrations) {
    if (!appliedSet.has(m.id)) {
      console.log(`🚀 Executing migration: ${m.id}...`);
      await m.up(sequelize, models);
      await sequelize.query(
        `INSERT INTO "_schema_migrations" (id, applied_at) VALUES (?, NOW());`,
        { replacements: [m.id] }
      );
      console.log(`✅ Migration ${m.id} completed successfully.`);
    }
  }
}

module.exports = { runMigrations, migrations };
