const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

const KeToanKinhPhiNguoiNhan = sequelize.define('KeToanKinhPhiNguoiNhan', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  bang_chi_id: { type: DataTypes.INTEGER, allowNull: false },
  stt: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
  ma_nhan_su: { type: DataTypes.STRING(50), allowNull: true },
  ho_ten: { type: DataTypes.STRING(255), allowNull: false },
  nhiem_vu: { type: DataTypes.STRING(255), allowNull: true },
  so_tai_khoan: { type: DataTypes.STRING(100), allowNull: true },
  he_so: { type: DataTypes.DECIMAL(10, 4), allowNull: false, defaultValue: 0 },
  ngay_cong_chuan: { type: DataTypes.DECIMAL(10, 2), allowNull: true },
  ngay_huong: { type: DataTypes.DECIMAL(10, 2), allowNull: true },
  tien_dieu_chinh: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: 0 },
  so_tien: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: 0 },
  ghi_chu: { type: DataTypes.TEXT, allowNull: true },
}, {
  tableName: 'core_ke_toan_kinh_phi_nguoi_nhan',
  timestamps: true,
  createdAt: 'created_at',
  updatedAt: 'updated_at',
  indexes: [{ fields: ['bang_chi_id', 'stt'] }],
});

module.exports = KeToanKinhPhiNguoiNhan;
