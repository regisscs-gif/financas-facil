#!/usr/bin/env python3
"""Roda a suíte E2E do FinançasFácil.

  python3 tests/run.py              # tudo
  python3 tests/run.py -k cartão    # só testes cujo nome contém "cartão"
  python3 tests/run.py --headed     # mostra o navegador
  python3 tests/run.py -x           # para na primeira falha
"""
import argparse, os, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import harness  # noqa: E402
import test_app  # noqa: E402,F401  (registra os testes)

if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('-k', dest='filtro')
    ap.add_argument('--headed', action='store_true')
    ap.add_argument('-x', dest='parar', action='store_true')
    a = ap.parse_args()
    sys.exit(0 if harness.rodar(a.filtro, a.headed, a.parar) else 1)
