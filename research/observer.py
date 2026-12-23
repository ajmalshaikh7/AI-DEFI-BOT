"""Bounded, single-run Areiōn paper observer. Python 3.9+, standard library."""
import argparse
import datetime as dt
import hashlib
import json
import math
import os
import sqlite3
import time
import urllib.request
from pathlib import Path

HOUR = 3_600_000
DURATION = 48 * HOUR
FLOOR = 0.02
IDS = 'ABC'
BASE = 'http://127.0.0.1:8794'
FIELDS = ('paths', 'quotes', 'estimates', 'ready', 'attempts', 'completed',
          'positive', 'floor', 'errors', 'controls', 'gross_positive',
          'gas_losses', 'missing_attempts', 'missing_positives', 'bad_results')


def stamp():
    return time.time_ns() // 1_000_000


def utc(ms):
    return dt.datetime.fromtimestamp(ms / 1000, dt.timezone.utc).isoformat(timespec='seconds')


def init(db, start_ms):
    with db:
        db.execute('CREATE TABLE IF NOT EXISTS run (id INTEGER PRIMARY KEY, data TEXT)')
        db.execute('CREATE TABLE IF NOT EXISTS hours (h INTEGER PRIMARY KEY, data TEXT)')
        db.execute('CREATE TABLE IF NOT EXISTS cycles (strategy TEXT, digest TEXT, PRIMARY KEY(strategy,digest))')
        db.execute('INSERT OR IGNORE INTO run VALUES (1,?)', (json.dumps(dict(
            start=start_ms, end=start_ms+DURATION, last=0, scans=0, previous={},
            changes=0, restarts=0, max_gap_ms=0, unavailable=0, stop_confirmed=False)),))


def meta(db):
    return json.loads(db.execute('SELECT data FROM run WHERE id=1').fetchone()[0])


def save(db, data):
    db.execute('UPDATE run SET data=? WHERE id=1', (json.dumps(data),))


def empty():
    return {i: dict.fromkeys(FIELDS, 0) | dict(best=None, failures={}, skips={}) for i in IDS}


def add(target, key, n=1):
    target[key] = target.get(key, 0) + n


def fingerprint(q):
    # Pool order alone loses trade direction for two-pool cycles.
    pools = [p.lower() for p in q['pools']]
    tokens = q['path'].split(' → ')
    if len(tokens) != len(pools)+1:
        tokens = ['?'] * (len(pools)+1)
    legs = list(zip(pools, tokens, tokens[1:]))
    cycle = min(legs[i:] + legs[:i] for i in range(len(legs)))
    return hashlib.sha256(json.dumps([q['chain'], cycle]).encode()).hexdigest()


def valid_result(x):
    return (isinstance(x, dict) and isinstance(x.get('block'), int) and x['block'] > 0
            and isinstance(x.get('hash'), str) and len(x['hash']) == 66
            and x['hash'].startswith('0x')
            and all(type(x.get(k)) in (int, float) and math.isfinite(x[k])
                    for k in ('gross', 'gas', 'net'))
            and x['gas'] > 0 and math.isclose(x['gross']-x['gas'], x['net'], abs_tol=1e-10))


def record(db, run, hour, row, ts, epoch):
    i = row['id']
    a = hour[i]
    for k in ('paths', 'quotes', 'ready'):
        a[k] += row.get(k, 0)
    a['estimates'] += row.get('positive', 0)
    for k, v in row.get('skips', {}).items():
        add(a['skips'], k, v)
    q, x = row.get('trial'), row.get('result')
    calls, hits = row.get('calls', 0), row.get('positiveChecks', 0)
    prev = run['previous'].get(i)
    if prev and prev[0] == epoch:
        a['missing_attempts'] += max(0, calls-prev[1]-int(bool(q)))
        a['missing_positives'] += max(0, hits-prev[2]-int(valid_result(x) and x['net'] > 0))
    run['previous'][i] = [epoch, calls, hits]
    if not q:
        return
    a['attempts'] += 1
    a['controls'] += int(q.get('net', 0) <= 0)
    if row.get('error') or not valid_result(x):
        a['errors'] += 1
        if x is not None:
            a['bad_results'] += 1
        reason = str(row.get('error') or 'Missing or malformed result')
        add(a['failures'], reason if reason.isalpha() or reason.replace(' ', '').isalpha() else 'RPC or ABI error')
        return
    a['completed'] += 1
    a['gross_positive'] += int(x['gross'] > 0)
    a['gas_losses'] += int(x['gross'] > 0 and x['net'] <= 0)
    if x['net'] > 0:
        a['positive'] += 1
        db.execute('INSERT OR IGNORE INTO cycles VALUES (?,?)', (i, fingerprint(q)))
    if x['net'] >= FLOOR:  # Do not round before the decision.
        a['floor'] += 1
    if not a['best'] or x['net'] > a['best']['net']:
        a['best'] = dict(x, time=utc(ts), chain=q['chain'], path=q['path'][:280],
                         dex=q.get('dex','')[:280], pools=q['pools'], usd=q.get('usd'),
                         estimated_net=q.get('net'))


def ingest(db, state):
    run = meta(db)
    ts, c = state.get('updated'), state.get('comparison')
    if (not state.get('running') or not ts or not c or ts <= run['last']
            or not run['start'] <= ts < run['end']):
        return False
    if sorted(r['id'] for r in c['rows']) != list(IDS):
        raise ValueError('Unknown strategy schema')
    h = (ts-run['start']) // HOUR
    saved = db.execute('SELECT data FROM hours WHERE h=?', (h,)).fetchone()
    bucket = json.loads(saved[0]) if saved else dict(scans=0, rows=empty())
    with db:
        epoch = [state.get('scanId'), c['since']]
        for row in c['rows']:
            record(db, run, bucket['rows'], row, ts, epoch)
        if run['scans']:
            run['restarts'] += int(run['scanId'] != state.get('scanId'))
            run['changes'] += int(run['config'] != state.get('config'))
        run['scanId'], run['config'] = state.get('scanId'), state.get('config')
        run['max_gap_ms'] = max(run['max_gap_ms'], ts-(run['last'] or run['start']))
        run['last'] = ts
        run['scans'] += 1
        bucket['scans'] += 1
        db.execute('INSERT OR REPLACE INTO hours VALUES (?,?)', (h, json.dumps(bucket)))
        save(db, run)
    return True


def summary(db, now_ms):
    run = meta(db)
    totals = empty()
    hours = []
    for h, raw in db.execute('SELECT h,data FROM hours ORDER BY h'):
        bucket = json.loads(raw)
        hours.append(dict(hour=h+1, scans=bucket['scans'], **{
            i: [r['completed'], r['positive'], r['floor']] for i, r in bucket['rows'].items()}))
        for i, r in bucket['rows'].items():
            a = totals[i]
            for k in FIELDS:
                a[k] += r[k]
            for k in ('failures','skips'):
                for reason, n in r[k].items():
                    add(a[k], reason, n)
            if r['best'] and (not a['best'] or r['best']['net'] > a['best']['net']):
                a['best'] = r['best']
    for i, a in totals.items():
        a['unique'] = db.execute('SELECT COUNT(*) FROM cycles WHERE strategy=?', (i,)).fetchone()[0]
    qualifies = [i for i in IDS if totals[i]['floor']]
    status = 'RUNNING' if now_ms < run['end'] else ('GO' if qualifies else 'NO-GO')
    gap = max(run['max_gap_ms'], min(run['end'],now_ms)-(run['last'] or run['start']))
    return dict(status=status, start=utc(run['start']), end=utc(run['end']),
                observed_through=utc(run['last']) if run['last'] else None,
                scans=run['scans'], hours_with_data=len(hours), longest_gap_seconds=gap/1000,
                unavailable_polls=run['unavailable'], scan_changes=run['restarts'],
                config_changes=run['changes'], stop_confirmed=run['stop_confirmed'],
                qualifying_strategies=qualifies, strategies=totals, hourly=hours)

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


client = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())


def api(path):
    if path not in ('/run', '/api/state', '/api/stop'):
        raise ValueError('Unknown endpoint')
    req = urllib.request.Request(BASE + path)
    if path == '/api/stop':
        req = urllib.request.Request(BASE + path, data=b'', headers={'Origin': BASE, 'X-Relay': 'console'})
    with client.open(req, timeout=4) as response:
        return json.load(response)


def paper():
    gate = api('/run')
    if gate.get('tradingEnabled') is not False:
        raise RuntimeError('Paper-only mode not confirmed')
    return gate


def finish(db, now, stop):
    run = meta(db)
    if now < run['end']:
        raise ValueError('Observation window still open')
    report = summary(db, now)
    if report['status'] == 'NO-GO' and stop and not run['stop_confirmed']:
        if paper()['running']:
            api('/api/stop')
        if paper()['running'] is not False:
            raise RuntimeError('Could not confirm scanner stopped')
        with db:
            run['stop_confirmed'] = True
            save(db, run)
    return summary(db, now)


def write_report(dest, report):
    temp = dest.with_suffix('.tmp')
    temp.write_text(json.dumps(report, indent=2, allow_nan=False)+'\n', encoding='utf-8')
    temp.replace(dest)


def observe(db, dest, stop):
    end = meta(db)['end']
    while True:
        now = stamp()
        try:
            gate = paper()
            state = api('/api/state')
            if gate['scanId'] == state.get('scanId') and state.get('updated', 0) and state['updated'] <= stamp():
                ingest(db, state)
            if not gate['running'] or not state.get('comparison'):
                raise ValueError('Absent sample')
        except (OSError, ValueError, KeyError, RuntimeError, TypeError):
            with db:
                run = meta(db)
                run['unavailable'] += 1
                save(db, run)
        if now >= end:
            break
        time.sleep(min(2, max(0, (end-stamp())/1000)))
    write_report(dest, summary(db,stamp()))
    write_report(dest, finish(db,stamp(),stop))


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument('command', choices=['run','status'])
    args.add_argument('--stop-on-no-go', action='store_true',
                      help='Stop the local paper scanner only after the full window with no qualifying result')
    opts = args.parse_args()
    os.umask(0o077)
    file = Path('paper48.sqlite')
    if opts.command == 'status':
        with sqlite3.connect(file.resolve().as_uri()+'?mode=ro', uri=True) as db:
            print(json.dumps(summary(db,stamp()), indent=2))
        return
    if not file.exists() and not paper()['running']:
        raise RuntimeError('Start a paper scan before the test')
    with sqlite3.connect(file) as db:
        init(db, stamp())
        observe(db, Path('results.json'), opts.stop_on_no_go)


if __name__ == '__main__':
    main()
