const args = process.argv.slice(2);

if (!args.length || (args.length === 1 && args[0] === '--help')) {
  console.log('ZKai is offline. Run node check.mjs for offline tests or node bot.mjs --live to publish.');
} else if (args.length !== 1 || args[0] !== '--live') {
  console.error('Usage: node bot.mjs [--live]');
  process.exitCode = 1;
} else {
  const required = ['X_EXPECTED_USERNAME', 'OPENAI_API_KEY', 'X_API_KEY', 'X_API_SECRET',
    'X_ACCESS_TOKEN', 'X_ACCESS_TOKEN_SECRET', 'X_BEARER_TOKEN'];
  const missing = required.filter(name => !process.env[name]?.trim());
  if (process.env.ZKAI_SELFTEST || missing.length) {
    console.error(missing.length ? 'Missing settings: ' + missing.join(', ') : 'Disable test mode first.');
    process.exitCode = 1;
  } else {
    const { action } = await import('./worker.mjs');
    try {
      await action({ op: 'connect', verify: true });
      await action({ op: 'config', min: 10, max: 20, auto: true, originals: true });
      await action({ op: 'start' });
      console.log('ZKai started. Press Ctrl+C to stop.');
      let last = '';
      const monitor = setInterval(async () => {
        const s = await action({ op: 'state' });
        const status = [s.listening, s.pending.length + ' pending replies',
          s.postError, s.streamError].filter(Boolean).join(' | ');
        if (status !== last) console.log(status);
        last = status;
      }, 5000);
      for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, async () => {
        clearInterval(monitor);
        await action({ op: 'pause' });
      });
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
