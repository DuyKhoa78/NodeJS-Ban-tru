const { DataTypes } = require('sequelize');
const sequelize = require('../../src/config/database');

const KeToanGvcnLop = sequelize.define(
    'KeToanGvcnLop',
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
        lop: {
            type: DataTypes.STRING(20),
            allowNull: false,
        },
        nhan_su_id: {
            type: DataTypes.INTEGER,
            allowNull: true,
        },
        ho_ten: {
            type: DataTypes.STRING(150),
            allowNull: false,
            defaultValue: '',
        },
        phu_cap_co_dinh: {
            type: DataTypes.DECIMAL(15, 2),
            allowNull: true,
        },
        so_hs_override: {
            type: DataTypes.INTEGER,
            allowNull: true,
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
        tableName: 'core_ke_toan_gvcn_lop',
        timestamps: true,
        createdAt: 'created_at',
        updatedAt: 'updated_at',
        indexes: [
            {
                unique: true,
                fields: ['nam_hoc', 'nam', 'thang', 'lop'],
            },
        ],
    }
);

module.exports = KeToanGvcnLop;
