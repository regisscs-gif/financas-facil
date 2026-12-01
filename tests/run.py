#!/usr/bin/env python3
"""Roda os testes do FinançasFácil: core/ (Node, dois fusos), Edge Functions (Deno) e a suíte E2E.

  python3 tests/run.py              # tudo
  python3 tests/run.py --core       # só os rápidos: core/ + Edge Functions
  python3 tests/run.py -k cartão    # só testes cujo nome contém "cartão"
  python3 tests/run.py --headed     # mostra o navegador
  python3 tests/run.py -x           # para na primeira falha
"""
import argparse, glob, os, subprocess, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import harness  # noqa: E402
import test_app  # noqa: E402,F401  (registra os testes)

AQUI = os.path.dirname(os.path.abspath(__file__))


def testes_core():
    """node --test tests/core/ no fuso do app e em UTC (o das Edge Functions)."""
    arqs = sorted(glob.glob(os.path.join(AQUI, 'core', '*.test.js')))
    ok = True
    for tz in ('America/Sao_Paulo', 'UTC'):
        r = subprocess.run(['node', '--test'] + arqs, env=dict(os.environ, TZ=tz), capture_output=True, text=True)
        linhas = [l for l in r.stdout.splitlines() if l.startswith(('ℹ pass', 'ℹ fail'))]
        print('core/ (TZ=%s): %s' % (tz, ', '.join(l[2:] for l in linhas)))
        if r.returncode != 0:
            ok = False
            print(r.stdout[-4000:], r.stderr[-2000:])
    return ok


def testes_funcoes():
    """deno test tests/api/ — Edge Functions com Supabase/Pluggy simulados (copia o core/ antes)."""
    raiz = os.path.dirname(AQUI)
    r = subprocess.run([os.path.join(raiz, 'tools', 'funcoes.sh'), 'check'], capture_output=True, text=True)
    if r.returncode != 0:
        print('funções: deno check falhou\n' + r.stdout[-3000:] + r.stderr[-3000:])
        return False
    r = subprocess.run(['deno', 'test', '--allow-env', '--allow-read', '--quiet', os.path.join(AQUI, 'api')],
                       capture_output=True, text=True, env=dict(os.environ, NO_COLOR='1'))
    fim = [l for l in (r.stdout + r.stderr).splitlines() if ' passed ' in l]
    print('funções (deno): %s' % (fim[-1].strip() if fim else 'sem resumo'))
    if r.returncode != 0:
        print(r.stdout[-5000:], r.stderr[-3000:])
    return r.returncode == 0


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('-k', dest='filtro')
    ap.add_argument('--headed', action='store_true')
    ap.add_argument('-x', dest='parar', action='store_true')
    ap.add_argument('--core', action='store_true', help='só os testes rápidos (core/ + Edge Functions)')
    a = ap.parse_args()
    ok = True
    if not a.filtro:
        ok = testes_core() and testes_funcoes()
        if a.core or (a.parar and not ok):
            sys.exit(0 if ok else 1)
    ok = harness.rodar(a.filtro, a.headed, a.parar) and ok
    sys.exit(0 if ok else 1)
