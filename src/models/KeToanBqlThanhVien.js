const { DataTypes } = require('sequelize');
const sequelize = require('../../src/config/database');

const KeToanBqlThanhVien = sequelize.define(
    'KeToanBqlThanhVien',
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
        stt: {
            type: DataTypes.INTEGER,
            allowNull: false,
            defaultValue: 1,
        },
        nhan_su_id: {
            type: DataTypes.INTEGER,
            allowNull: true,
        },
        ho_ten: {
            type: DataTypes.STRING(150),
            allowNull: false,
        },
        nhiem_vu: {
            type: DataTypes.STRING(100),
            allowNull: false,
            defaultValue: '',
        },
        he_so: {
            type: DataTypes.DECIMAL(8, 2),
            allowNull: false,
            defaultValue: 0.5,
        },
        dieu_chinh_lam_tron: {
            type: DataTypes.DECIMAL(10, 2),
            allowNull: false,
            defaultValue: 0,
        },
        so_tai_khoan: {
            type: DataTypes.STRING(50),
            allowNull: true,
            defaultValue: '',
        },
        ghi_chu: {
            type: DataTypes.TEXT,
            allowNull: true,
            defaultValue: '',
        },
        kich_hoat: {
            type: DataTypes.BOOLEAN,
            allowNull: false,
            defaultValue: true,
        },
    },
    {
        tableName: 'core_ke_toan_bql_thanh_vien',
        timestamps: true,
        createdAt: 'created_at',
        updatedAt: 'updated_at',
        indexes: [
            {
                fields: ['nam_hoc', 'nam', 'thang'],
            },
        ],
    }
);

module.exports = KeToanBqlThanhVien;
