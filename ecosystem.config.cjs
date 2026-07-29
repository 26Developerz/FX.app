module.exports = {
  apps: [
    {
      name: 'oanda-chroma',
      cwd: '/opt/algoedgefx/chroma',
      script: '/opt/algoedgefx/chroma/.venv/bin/chroma',
      args: [
        'run',
        '--path',
        '/opt/algoedgefx/chroma/data',
        '--host',
        '127.0.0.1',
        '--port',
        '8000',
      ],
      interpreter: 'none',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_memory_restart: '1G',
      env: {
        ANONYMIZED_TELEMETRY: 'FALSE',
      },
    },
    {
      name: 'oanda-backend',
      cwd: './backend',
      script: 'dist/index.js',
      node_args: '--import @specific-dev/framework/telemetry',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_memory_restart: '750M',
      env: {
        NODE_ENV: 'production',
      },
    },
  ],
};