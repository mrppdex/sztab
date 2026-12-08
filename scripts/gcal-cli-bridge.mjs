#!/usr/bin/env node
/**
 * Optional local CLI bridge for testing Google Calendar REST v3 sync from Node.
 * Usage:
 *   GCAL_ACCESS_TOKEN=... node scripts/gcal-cli-bridge.mjs list-busy 2026-12-07
 */

const [, , command = 'help', arg1] = process.argv;
const token = process.env.GCAL_ACCESS_TOKEN;

async function main() {
  if (command === 'help' || !token) {
    console.log(
      'SZTAB Google Calendar CLI Bridge\n' +
        'Set GCAL_ACCESS_TOKEN=<oauth2-token> and run:\n' +
        '  node scripts/gcal-cli-bridge.mjs list-busy <YYYY-MM-DD>',
    );
    process.exit(0);
  }

  if (command === 'list-busy') {
    const weekStart = arg1 || new Date().toISOString().slice(0, 10);
    const start = `${weekStart}T00:00:00Z`;
    const endDate = new Date(`${weekStart}T00:00:00Z`);
    endDate.setUTCDate(endDate.getUTCDate() + 7);
    const end = endDate.toISOString();

    const url = `https://www.googleapis.com/calendar/v3/calendars/primary/events?singleEvents=true&orderBy=startTime&timeMin=${encodeURIComponent(start)}&timeMax=${encodeURIComponent(end)}`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      console.error(`GCal API error: ${res.status}`);
      process.exit(1);
    }
    const json = await res.json();
    console.log(JSON.stringify(json.items ?? [], null, 2));
    return;
  }

  console.error(`Unknown command: ${command}`);
  process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
