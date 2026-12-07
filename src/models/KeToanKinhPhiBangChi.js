const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

const KeToanKinhPhiBangChi = sequelize.define('KeToanKinhPhiBangChi', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  ky_id: { type: DataTypes.INTEGER, allowNull: false },
  danh_sach_ky_id: { type: DataTypes.JSONB, allowNull: true, defaultValue: null },
  loai_bang: { type: DataTypes.STRING(30), allowNull: false, defaultValue: 'bql' },
  ten_bang: { type: DataTypes.STRING(500), allowNull: false },
  ngay_lap: { type: DataTypes.DATEONLY, allowNull: true },
  trang_thai: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'nhap' },
  tong_tien: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: 0 },
  ghi_chu: { type: DataTypes.TEXT, allowNull: true },
  ngay_chot: { type: DataTypes.DATE, allowNull: true },
  nguoi_chot_id: { type: DataTypes.INTEGER, allowNull: true },
  nguoi_chot_ten: { type: DataTypes.STRING(255), allowNull: true },
  created_by_id: { type: DataTypes.INTEGER, allowNull: true },
  created_by_name: { type: DataTypes.STRING(255), allowNull: true },
  updated_by_id: { type: DataTypes.INTEGER, allowNull: true },
  updated_by_name: { type: DataTypes.STRING(255), allowNull: true },
}, {
  tableName: 'core_ke_toan_kinh_phi_bang_chi',
  timestamps: true,
  createdAt: 'created_at',
  updatedAt: 'updated_at',
  indexes: [{ fields: ['ky_id', 'loai_bang'] }, { fields: ['trang_thai'] }],
});

module.exports = KeToanKinhPhiBangChi;
