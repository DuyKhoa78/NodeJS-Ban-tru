const { DataTypes } = require('sequelize');
const sequelize = require('../../src/config/database');

const DiemDanhYTe = sequelize.define('DiemDanhYTe', {
  id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
  },
  ma_gv_id: {
    type: DataTypes.INTEGER,
    allowNull: true,
    references: { model: 'quanli_giaovien', key: 'id' },
  },
  ho_ten: {
    type: DataTypes.STRING(150),
    allowNull: false,
    defaultValue: 'Mai Quỳnh Châu',
  },
  loai_cong_tac: {
    type: DataTypes.STRING(30),
    allowNull: false,
    defaultValue: 'y_te',
    comment: 'y_te (Mai Quỳnh Châu) | thiet_bi (Trần Nhật Tân)',
  },
  ngay: {
    type: DataTypes.DATEONLY,
    allowNull: false,
  },
  co_mat: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: true,
  },
  ghi_chu: {
    type: DataTypes.TEXT,
    allowNull: true,
    defaultValue: '',
  },
  nguoi_cap_nhat_id: {
    type: DataTypes.INTEGER,
    allowNull: true,
    references: { model: 'accounts_staffuser', key: 'id' },
  },
  ngay_cap_nhat: {
    type: DataTypes.DATE,
    allowNull: false,
    defaultValue: DataTypes.NOW,
  },
}, {
  tableName: 'nghiepvu_diemdanh_y_te',
  timestamps: false,
  indexes: [
    {
      unique: true,
      fields: ['ngay', 'loai_cong_tac'],
    },
  ],
});

module.exports = DiemDanhYTe;
