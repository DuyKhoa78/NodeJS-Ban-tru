'use strict';

module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      CREATE TABLE IF NOT EXISTS "core_ke_toan_kinh_phi_cau_hinh_bql" (
        "id" SERIAL PRIMARY KEY,
        "nam_hoc" VARCHAR(20) NOT NULL UNIQUE,
        "danh_sach_bql" JSONB NOT NULL DEFAULT '[]'::jsonb,
        "to_truong_bm" JSONB NOT NULL DEFAULT '{}'::jsonb,
        "updated_by_id" INTEGER,
        "updated_by_name" VARCHAR(255),
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(`
      DROP TABLE IF EXISTS "core_ke_toan_kinh_phi_cau_hinh_bql";
    `);
  },
};
