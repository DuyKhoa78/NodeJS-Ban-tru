const { DataTypes } = require('sequelize');
const sequelize = require('../../src/config/database');

const ThucDon = sequelize.define('ThucDon', {
  ngay: {
    type: DataTypes.DATEONLY,
    primaryKey: true,
    comment: 'Ngày áp dụng thực đơn (YYYY-MM-DD)',
  },
  loai_bua: {
    type: DataTypes.STRING(20),
    allowNull: false,
    defaultValue: 'com',
    comment: 'com = Bữa cơm (Món chính, phụ, canh, xào); mon_nuoc = Không ăn cơm (Bún, bánh canh... 1-2 món)',
  },
  mon_man: {
    type: DataTypes.TEXT,
    allowNull: true,
    comment: 'Món chính (bữa cơm) hoặc Món 1 (không ăn cơm)',
  },
  mon_phu: {
    type: DataTypes.TEXT,
    allowNull: true,
    comment: 'Món phụ (bữa cơm) hoặc Món 2 tùy chọn (không ăn cơm)',
  },
  mon_xao: {
    type: DataTypes.TEXT,
    allowNull: true,
    comment: 'Món xào (bữa cơm)',
  },
  mon_canh: {
    type: DataTypes.TEXT,
    allowNull: true,
    comment: 'Món canh (bữa cơm)',
  },
  trang_mieng: {
    type: DataTypes.TEXT,
    allowNull: true,
    comment: 'Không sử dụng (giữ tương thích schema cũ)',
  },
  ghi_chu: {
    type: DataTypes.TEXT,
    allowNull: true,
    comment: 'Ghi chú bổ sung cho bữa ăn',
  },
  hinh_anh: {
    type: DataTypes.TEXT,
    allowNull: true,
    comment: 'Ảnh thực đơn ngày (data URI JPEG đã nén)',
  },
  nguoi_cap_nhat_id: {
    type: DataTypes.INTEGER,
    allowNull: true,
    references: { model: 'accounts_staffuser', key: 'id' },
  },
  nguoi_cap_nhat_ten: {
    type: DataTypes.STRING(255),
    allowNull: true,
  },
  created_at: {
    type: DataTypes.DATE,
    defaultValue: DataTypes.NOW,
  },
  updated_at: {
    type: DataTypes.DATE,
    defaultValue: DataTypes.NOW,
  },
}, {
  tableName: 'core_thucdon',
  timestamps: false,
});

module.exports = ThucDon;
