const { Sequelize } = require('sequelize');

const databaseUrl = process.env.DATABASE_URL || 'postgres://localhost:5432/bantru_placeholder';

const sequelize = new Sequelize(databaseUrl, {
  dialect: 'postgres',
  dialectOptions: {
    ssl: {
      require: true,
      rejectUnauthorized: false,
    },
    // Tắt prepared statements để tương thích với Supabase pgBouncer transaction mode (port 6543)
    prepareThreshold: 0,
  },
  logging: process.env.NODE_ENV === 'development' ? console.log : false,
  pool: {
    max: parseInt(process.env.DB_POOL_MAX || (process.env.NODE_ENV === 'production' ? '8' : '4'), 10),
    min: 0,        // Không giữ kết nối idle để tránh vượt giới hạn pool_size: 15 của Supabase session mode
    acquire: 20000,
    idle: 10000,   // Trả kết nối về pool sau 10s nhàn rỗi
    evict: 5000,
  },
  timezone: 'Asia/Ho_Chi_Minh',
});

module.exports = sequelize;
