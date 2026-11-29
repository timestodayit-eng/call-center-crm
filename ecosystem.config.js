// PM2 দিয়ে চালানোর কনফিগ: pm2 start ecosystem.config.js
module.exports = {
  apps: [
    {
      name: 'call-center-crm',
      script: 'src/server.js',
      exec_mode: 'fork',
      instances: 1, // mConnex থেকে কল আনা এই প্রসেসেই চলে — একটাই রাখুন
      autorestart: true,
      max_memory_restart: '400M',
      env: { NODE_ENV: 'production' },
    },
  ],
};
