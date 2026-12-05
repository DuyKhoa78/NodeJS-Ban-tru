const { DataTypes } = require('sequelize');
const sequelize = require('../../src/config/database');

const KeToanDoanhThuNamHoc = sequelize.define(
    'KeToanDoanhThuNamHoc',
    {
        id: {
            type: DataTypes.INTEGER,
            primaryKey: true,
            autoIncrement: true,
        },
        nam_hoc: {
            type: DataTypes.STRING(20),
            allowNull: false,
            unique: true,
        },
        don_gia_ban_tru: {
            type: DataTypes.DECIMAL(15, 2),
            allowNull: false,
            defaultValue: 250000,
        },
        ty_le_qlbt: {
            type: DataTypes.DECIMAL(5, 2),
            allowNull: false,
            defaultValue: 35,
        },
        ty_le_thue: {
            type: DataTypes.DECIMAL(5, 2),
            allowNull: false,
            defaultValue: 2,
        },
        phu_cap_gvcn_co_dinh: {
            type: DataTypes.DECIMAL(15, 2),
            allowNull: false,
            defaultValue: 300000,
        },
        phu_cap_gvcn_moi_hs: {
            type: DataTypes.DECIMAL(15, 2),
            allowNull: false,
            defaultValue: 10000,
        },
        ton_dau: {
            type: DataTypes.DECIMAL(15, 2),
            allowNull: false,
            defaultValue: 0,
        },
        ghi_chu: {
            type: DataTypes.TEXT,
            allowNull: true,
        },
    },
    {
        tableName: 'core_ke_toan_doanh_thu_nam_hoc',
        timestamps: true,
        createdAt: 'created_at',
        updatedAt: 'updated_at',
    }
);

module.exports = KeToanDoanhThuNamHoc;
