"""Forward a fresh main-branch accounting instruction, never generator controls."""
import json
import os
import re
from datetime import datetime, timezone, timedelta
from http.client import HTTPSConnection
from pathlib import Path


def command(raw, now):
    data = json.loads(raw)
    action = data['action']
    keys = {'action', 'issuedAt'}
    if action == 'exclude':
        keys.update(('from', 'to'))
        start, end = (datetime.fromisoformat(data[k]) for k in ('from', 'to'))
        if not now - timedelta(days=7) <= start < end <= now:
            raise ValueError('invalid period')
    elif action not in ('start', 'stop', 'check'):
        raise ValueError('unknown accounting action')
    age = (now - datetime.fromisoformat(data.pop('issuedAt'))).total_seconds()
    if not 0 <= age <= 300 or set(data) != keys - {'issuedAt'}:
        raise ValueError('expired or invalid instruction')
    return data


def main():
    data = command(Path('operations/generator.json').read_text(), datetime.now(timezone.utc))
    token = os.environ.get('ACTUAL_ADMIN_TOKEN', '')
    if not re.fullmatch('[0-9a-fA-F]{64}', token):
        raise SystemExit('Configure ACTUAL_ADMIN_TOKEN in Actions secrets')
    gateway = HTTPSConnection('nashe-svitlo-ecoflow.ssolovko.workers.dev', timeout=15)
    try:
        gateway.request('POST', '/actual-generator', json.dumps({} if data['action'] == 'check' else data), {
            'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json',
            'Origin': 'https://epicman1997.github.io'})
        response = gateway.getresponse()
        if data['action'] == 'check':
            # An empty object cannot change the log. Only the authenticated
            # handler returns this exact validation error after both auth checks.
            if response.status == 400 and json.load(response) == {'error': 'invalid_period_or_action'}:
                print('Generator credentials verified without modifying history')
                return
            raise SystemExit(f'Credential check failed: HTTP {response.status}')
        if response.status != 200:
            raise SystemExit(f'Accounting failed: HTTP {response.status}')
        result = json.load(response)
        if result.get('version') != 1 or 'generatorSince' not in result:
            raise SystemExit('Unexpected accounting response')
        if data['action'] != 'exclude' and (result['generatorSince'] is None) != (data['action'] == 'stop'):
            raise SystemExit('State not confirmed')
        print('Generator accounting accepted')
    finally:
        gateway.close()


if __name__ == '__main__':
    main()
