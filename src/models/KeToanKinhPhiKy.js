const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

const KeToanKinhPhiKy = sequelize.define('KeToanKinhPhiKy', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  nam_hoc: { type: DataTypes.STRING(20), allowNull: false },
  loai_hoat_dong: { type: DataTypes.STRING(30), allowNull: false },
  ten_dot: { type: DataTypes.STRING(255), allowNull: false },
  thang: { type: DataTypes.INTEGER, allowNull: true },
  ky_quyet_toan: { type: DataTypes.INTEGER, allowNull: true },
  dot_thu: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
  nam: { type: DataTypes.INTEGER, allowNull: true },
  tu_ngay: { type: DataTypes.DATEONLY, allowNull: true },
  den_ngay: { type: DataTypes.DATEONLY, allowNull: true },
  so_hs_thu_cong: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  doanh_thu_thu_cong: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: 0 },
  ngay_hoa_don: { type: DataTypes.DATEONLY, allowNull: true },
  don_gia: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: 0 },
  ty_le_trich: { type: DataTypes.DECIMAL(7, 4), allowNull: false, defaultValue: 0 },
  ty_le_hoa_don: { type: DataTypes.DECIMAL(7, 4), allowNull: false, defaultValue: 0 },
  ty_le_thue_tndn: { type: DataTypes.DECIMAL(7, 4), allowNull: false, defaultValue: 2 },
  ty_le_csvc: { type: DataTypes.DECIMAL(7, 4), allowNull: false, defaultValue: 5 },
  tien_to_truong: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: 500000 },
  tien_gvcn: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: 4200000 },
  trang_thai: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'nhap' },
  ngay_chot: { type: DataTypes.DATE, allowNull: true },
  nguoi_chot_id: { type: DataTypes.INTEGER, allowNull: true },
  nguoi_chot_ten: { type: DataTypes.STRING(255), allowNull: true },
  ghi_chu: { type: DataTypes.TEXT, allowNull: true },
  created_by_id: { type: DataTypes.INTEGER, allowNull: true },
  created_by_name: { type: DataTypes.STRING(255), allowNull: true },
  updated_by_id: { type: DataTypes.INTEGER, allowNull: true },
  updated_by_name: { type: DataTypes.STRING(255), allowNull: true },
}, {
  tableName: 'core_ke_toan_kinh_phi_ky',
  timestamps: true,
  createdAt: 'created_at',
  updatedAt: 'updated_at',
  indexes: [
    { fields: ['nam_hoc', 'loai_hoat_dong', 'nam', 'thang'] },
    { fields: ['trang_thai'] },
  ],
});

module.exports = KeToanKinhPhiKy;
