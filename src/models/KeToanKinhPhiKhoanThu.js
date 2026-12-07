const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

const KeToanKinhPhiKhoanThu = sequelize.define('KeToanKinhPhiKhoanThu', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  ky_id: { type: DataTypes.INTEGER, allowNull: false },
  ma_hoc_sinh: { type: DataTypes.STRING(50), allowNull: false },
  ho_ten: { type: DataTypes.STRING(255), allowNull: false },
  lop: { type: DataTypes.STRING(30), allowNull: true },
  ngay_thu: { type: DataTypes.DATEONLY, allowNull: false },
  so_chung_tu: { type: DataTypes.STRING(100), allowNull: true },
  so_tien: { type: DataTypes.DECIMAL(15, 2), allowNull: false },
  hinh_thuc_thu: { type: DataTypes.STRING(100), allowNull: true },
  nguon_file: { type: DataTypes.STRING(255), allowNull: true },
  nguon_sheet: { type: DataTypes.STRING(255), allowNull: true },
  dong_nguon: { type: DataTypes.INTEGER, allowNull: true },
  chu_ky_nguon: { type: DataTypes.STRING(64), allowNull: false },
  ghi_chu: { type: DataTypes.TEXT, allowNull: true },
  created_by_id: { type: DataTypes.INTEGER, allowNull: true },
  created_by_name: { type: DataTypes.STRING(255), allowNull: true },
  updated_by_id: { type: DataTypes.INTEGER, allowNull: true },
  updated_by_name: { type: DataTypes.STRING(255), allowNull: true },
}, {
  tableName: 'core_ke_toan_kinh_phi_khoan_thu',
  timestamps: true,
  createdAt: 'created_at',
  updatedAt: 'updated_at',
  indexes: [
    { unique: true, fields: ['ky_id', 'chu_ky_nguon'] },
    { fields: ['ky_id', 'ma_hoc_sinh'] },
    { fields: ['ngay_thu'] },
  ],
});

module.exports = KeToanKinhPhiKhoanThu;
