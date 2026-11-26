"""Dados fictícios usados pelos testes (nenhum dado real de usuário).

Base (mês corrente = Novembro/2026, ciclo calendário):
  Fixos:  Salário +10.000 (dia 5) · Aluguel -2.500 (dia 10) · Internet -100 (dia 15)
  Lanç.:  Mercado -300 (12/11) · Freela +1.000 (20/11) · Farmácia -80 (15/10, mês anterior)
  Cartão: Nubank (fecha 10, vence 17, limite 5.000)
          Restaurante 200 eu (05/11) · Presente 150 FAMÍLIA (06/11) → fatura de Novembro
          Uber 50 eu (15/11, pós-fechamento) → fatura de Dezembro
  Novembro: receitas 11.000 · despesas 2.900 · saldo 8.100
"""
import copy

CATS_R = ['Salário', 'Freelance', 'Investimentos', 'Outros']
CATS_E = ['Moradia', 'Alimentação', 'Transporte', 'Saúde', 'Lazer', 'Educação', 'Vestuário', 'Outros']

_BASE = {
    'lancs': [
        {'id': 10, 'desc': 'Mercado', 'val': 300, 'data': '2026-11-12', 'cat': 'Alimentação', 'tipo': 'e', 'sub': 'av'},
        {'id': 11, 'desc': 'Freela', 'val': 1000, 'data': '2026-11-20', 'cat': 'Freelance', 'tipo': 'r', 'sub': 'av'},
        {'id': 12, 'desc': 'Farmácia', 'val': 80, 'data': '2026-10-15', 'cat': 'Saúde', 'tipo': 'e', 'sub': 'av'},
    ],
    'fixos': [
        {'id': 1, 'gid': 1, 'desc': 'Salário', 'val': 10000, 'dia': 5, 'cat': 'Salário', 'tipo': 'r', 'ini': '2026-01', 'fim': None},
        {'id': 2, 'gid': 2, 'desc': 'Aluguel', 'val': 2500, 'dia': 10, 'cat': 'Moradia', 'tipo': 'e', 'ini': '2026-01', 'fim': None},
        {'id': 3, 'gid': 3, 'desc': 'Internet', 'val': 100, 'dia': 15, 'cat': 'Moradia', 'tipo': 'e', 'ini': '2026-01', 'fim': None},
    ],
    'ocorrs': [],
    'cartoes': [{'id': 20, 'nome': 'Nubank', 'limite': 5000, 'fecha': 10, 'vence': 17}],
    'ccLancs': [
        {'id': 21, 'ccId': 20, 'desc': 'Restaurante', 'val': 200, 'data': '2026-11-05', 'cat': 'Alimentação', 'titular': 'eu', 'sub': 'av'},
        {'id': 22, 'ccId': 20, 'desc': 'Presente mae', 'val': 150, 'data': '2026-11-06', 'cat': 'Outros', 'titular': 'fam', 'sub': 'av'},
        {'id': 23, 'ccId': 20, 'desc': 'Uber', 'val': 50, 'data': '2026-11-15', 'cat': 'Transporte', 'titular': 'eu', 'sub': 'av'},
    ],
    'ccPagamentos': [], 'contas': [],
    'catsR': CATS_R, 'catsE': CATS_E,
    'cfg': {'modelo': 'cal', 'diaInicio': 1},
    'cofrinhos': [{'id': 1, 'nome': 'Férias'}],
    'cofrinhoMovs': [{'id': 1, 'cofId': 1, 'val': 1000, 'desc': 'Depósito inicial', 'data': '2026-10-01'}],
    'nid': 100, 'ngid': 10, 'noid': 1, 'ncid': 2, 'nmid': 2,
    # migrações já aplicadas (os testes de migração limpam estas flags)
    'migParcCSV': 1, 'migReconcParc2': 1, 'migDedupCase': 1, 'migCicloUtil1': 1,
}


def base_db(**over):
    d = copy.deepcopy(_BASE)
    d.update(copy.deepcopy(over))
    return d


def vazio():
    return base_db(lancs=[], fixos=[], cartoes=[], ccLancs=[], cofrinhos=[], cofrinhoMovs=[])


# Pluggy: conexão Itaú com conta corrente + cartão de crédito
def pluggy_itau():
    acc_bank = {'id': 'acc-cc', 'type': 'BANK', 'subtype': 'CHECKING_ACCOUNT', 'name': 'Conta Corrente', 'number': '1234-5'}
    acc_card = {'id': 'acc-card', 'type': 'CREDIT', 'subtype': 'CREDIT_CARD', 'name': 'Nubank', 'number': '9999'}
    tx = [
        # conta corrente (sinal = direção)
        {'plId': 'p-sal', 'accountId': 'acc-cc', 'accountType': 'BANK', 'description': 'Remuneracao EMPRESA ALFA', 'amount': 10000, 'date': '2026-11-05', 'category': 'Salary'},
        {'plId': 'p-alug', 'accountId': 'acc-cc', 'accountType': 'BANK', 'description': 'Pix enviado IMOBILIARIA LAR', 'amount': -2500, 'date': '2026-11-10', 'category': ''},
        {'plId': 'p-net', 'accountId': 'acc-cc', 'accountType': 'BANK', 'description': 'Pagamento de Pix QR Code CLARO NET', 'amount': -104.9, 'date': '2026-11-15', 'category': 'Telecommunications'},
        {'plId': 'p-pix', 'accountId': 'acc-cc', 'accountType': 'BANK', 'description': 'Pix enviado Joao Silva', 'amount': -45, 'date': '2026-11-18', 'category': ''},
        {'plId': 'p-dup', 'accountId': 'acc-cc', 'accountType': 'BANK', 'description': 'COMPRA MERCADO BOM', 'amount': -300, 'date': '2026-11-12', 'category': 'Groceries'},
        {'plId': 'p-fat', 'accountId': 'acc-cc', 'accountType': 'BANK', 'description': 'Pagamento fatura cartao', 'amount': -800, 'date': '2026-11-17', 'category': 'Credit card payment'},
        # cartão (sinal inconsistente → tudo despesa, exceto estorno/pagamento)
        {'plId': 'c-ifood', 'accountId': 'acc-card', 'accountType': 'CREDIT', 'description': 'IFOOD RESTAURANTE', 'amount': 64.9, 'date': '2026-11-03', 'category': 'Food'},
        {'plId': 'c-tv1', 'accountId': 'acc-card', 'accountType': 'CREDIT', 'description': 'LOJA TV 1/3', 'amount': 300, 'date': '2026-11-04', 'category': 'Shopping',
         'installment': {'n': 1, 'total': 3}},
        {'plId': 'c-est', 'accountId': 'acc-card', 'accountType': 'CREDIT', 'description': 'Estorno compra', 'amount': -20, 'date': '2026-11-07', 'category': ''},
    ]
    return {'item': {'id': 'item-1', 'status': 'UPDATED', 'connector': 'Itaú'}, 'accounts': [acc_bank, acc_card], 'transactions': tx}


def com_pluggy_configurado(**over):
    """db com a conexão Itaú já configurada (conta incluída, cartão → Nubank existente)."""
    d = base_db(**over)
    d['pluggyItems'] = ['item-1']
    d['pluggyItemNames'] = {'item-1': 'Itaú'}
    d['pluggyAccs'] = {
        'acc-cc': {'itemId': 'item-1', 'banco': 'Itaú', 'tipo': 'BANK', 'name': 'Conta Corrente', 'nome': 'Itaú', 'incluir': True, 'ccId': None, 'configurado': True},
        'acc-card': {'itemId': 'item-1', 'banco': 'Itaú', 'tipo': 'CREDIT', 'name': 'Nubank', 'nome': 'Nubank', 'incluir': True, 'ccId': 20, 'configurado': True},
    }
    return d
