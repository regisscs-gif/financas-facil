// core/index.js — o "cérebro" do FinançasFácil: regras sem tela, usadas pelo app (navegador),
// pelas Edge Functions (Deno) e pelos testes (Node). Ver REESTRUTURACAO.md.
export * from './datas.js';
export * from './ciclo.js';
export * from './fixos.js';
export * from './cartoes.js';
export * from './parcelas.js';
export * from './resumos.js';
export * from './categorias.js';
export * from './importacao.js';
export * from './migracoes.js';
export * from './comandos.js';
