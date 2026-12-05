const { DataTypes } = require('sequelize');
const sequelize = require('../../src/config/database');

const KeToanDoanhThuThang = sequelize.define(
    'KeToanDoanhThuThang',
    {
        id: {
            type: DataTypes.INTEGER,
            primaryKey: true,
            autoIncrement: true,
        },
        nam_hoc: {
            type: DataTypes.STRING(20),
            allowNull: false,
        },
        thang: {
            type: DataTypes.INTEGER,
            allowNull: false,
        },
        nam: {
            type: DataTypes.INTEGER,
            allowNull: false,
        },
        so_hs_thuc_thu: {
            type: DataTypes.INTEGER,
            allowNull: false,
            defaultValue: 0,
        },
        tien_thu_thuc_te: {
            type: DataTypes.DECIMAL(15, 2),
            allowNull: false,
            defaultValue: 0,
        },
        chi_vat_dung_vs: {
            type: DataTypes.DECIMAL(15, 2),
            allowNull: false,
            defaultValue: 0,
        },
        chi_dien_nuoc: {
            type: DataTypes.DECIMAL(15, 2),
            allowNull: false,
            defaultValue: 0,
        },
        chi_khac: {
            type: DataTypes.DECIMAL(15, 2),
            allowNull: false,
            defaultValue: 0,
        },
        ghi_chu: {
            type: DataTypes.TEXT,
            allowNull: true,
        },
        nguoi_cap_nhat_id: {
            type: DataTypes.INTEGER,
            allowNull: true,
        },
        nguoi_cap_nhat_ten: {
            type: DataTypes.STRING(255),
            allowNull: true,
        },
    },
    {
        tableName: 'core_ke_toan_doanh_thu_thang',
        timestamps: true,
        createdAt: 'created_at',
        updatedAt: 'updated_at',
        indexes: [
            {
                unique: true,
                fields: ['nam_hoc', 'nam', 'thang'],
            },
        ],
    }
);

module.exports = KeToanDoanhThuThang;
