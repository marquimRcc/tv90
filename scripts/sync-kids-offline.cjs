#!/usr/bin/env node
const { KidsOfflineManager, formatBytes } = require('../electron/kidsOfflineManager.cjs');

let lastLineAt = 0;

const manager = new KidsOfflineManager((state) => {
  const now = Date.now();
  if (state.currentVideo && now - lastLineAt > 800) {
    lastLineAt = now;
    const c = state.currentVideo;
    process.stdout.write(
      `\r[${state.completed}/${state.totalUnique}] (${state.overallPercent.toFixed(1)}%) ${c.videoId} ${c.percent.toFixed(1)}% @ ${c.speed} ETA ${c.eta} | disco: ${formatBytes(state.totalBytesOnDisk)}   `,
    );
  }
  if (state.finished || state.cancelled || state.error) {
    process.stdout.write('\n');
  }
});

process.on('SIGINT', () => {
  manager.stopSync();
});

manager
  .startSync({ retryFailures: process.argv.includes('--retry-failures') })
  .then((res) => {
    if (!res.ok) {
      console.error('Erro na sincronização:', res.error || res.message);
      process.exit(1);
    }
    const st = manager.getStatus();
    console.log(
      `Finalizado: ${st.completed}/${st.totalUnique} prontos (${formatBytes(st.totalBytesOnDisk)}), ${st.failed} falhas.`,
    );
  });
