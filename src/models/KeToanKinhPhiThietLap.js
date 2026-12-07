const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

const KeToanKinhPhiThietLap = sequelize.define('KeToanKinhPhiThietLap', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  nam_hoc: { type: DataTypes.STRING(20), allowNull: false },
  loai_hoat_dong: { type: DataTypes.STRING(30), allowNull: false },
  don_gia: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: 90000 },
  ty_le_trich: { type: DataTypes.DECIMAL(7, 4), allowNull: false, defaultValue: 17 },
  ty_le_hoa_don: { type: DataTypes.DECIMAL(7, 4), allowNull: false, defaultValue: 83 },
  ty_le_thue_tndn: { type: DataTypes.DECIMAL(7, 4), allowNull: false, defaultValue: 2 },
  ty_le_csvc: { type: DataTypes.DECIMAL(7, 4), allowNull: false, defaultValue: 5 },
  tien_to_truong: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: 500000 },
  so_lop_gvcn: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 28 },
  muc_gvcn_lop: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: 150000 },
  tien_gvcn: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: 4200000 },
  updated_by_id: { type: DataTypes.INTEGER, allowNull: true },
  updated_by_name: { type: DataTypes.STRING(255), allowNull: true },
}, {
  tableName: 'core_ke_toan_kinh_phi_thiet_lap',
  timestamps: true,
  createdAt: 'created_at',
  updatedAt: 'updated_at',
  indexes: [
    { unique: true, fields: ['nam_hoc', 'loai_hoat_dong'] },
  ],
});

module.exports = KeToanKinhPhiThietLap;
