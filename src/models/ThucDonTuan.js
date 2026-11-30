const { DataTypes } = require('sequelize');
const sequelize = require('../../src/config/database');

const ThucDonTuan = sequelize.define('ThucDonTuan', {
  tuan: {
    type: DataTypes.DATEONLY,
    primaryKey: true,
    comment: 'Ngày Thứ 2 đầu tuần (YYYY-MM-DD)',
  },
  tieu_de: {
    type: DataTypes.STRING(255),
    allowNull: true,
    comment: 'Tiêu đề thực đơn tuần',
  },
  hinh_anh: {
    type: DataTypes.TEXT,
    allowNull: true,
    comment: 'Ảnh bảng thực đơn cả tuần (data URI JPEG đã nén)',
  },
  ghi_chu: {
    type: DataTypes.TEXT,
    allowNull: true,
    comment: 'Ghi chú chung của tuần',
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
  tableName: 'core_thucdon_tuan',
  timestamps: false,
});

module.exports = ThucDonTuan;
