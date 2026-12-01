// core/categorias.js — uso e reescrita de categorias em todas as fontes e meses.
// sub='fat' fica de fora: a categoria dele é fixa ('Cartão de Crédito'), regerada por syncFaturas.

export function catsDoTipo(db,t){return t==='r'?(db.catsR||[]):(db.catsE||[]);}

// Quantos registros usam a categoria (lançamentos, cartão, fixos e ocorrências de edição).
export function contarCatUso(db,t,cat){
  var n=0;
  db.lancs.forEach(function(l){if(l.sub!=='fat'&&l.tipo===t&&l.cat===cat)n++;});
  if(t==='e')(db.ccLancs||[]).forEach(function(l){if(l.cat===cat)n++;});
  db.fixos.forEach(function(f){if(f.tipo===t&&f.cat===cat)n++;});
  (db.ocorrs||[]).forEach(function(o){if(!o.deleted&&o.tipo===t&&o.cat===cat)n++;});
  return n;
}

// Reescreve a categoria (antigo→novo) em todos os registros e nas regras aprendidas da sync.
export function reescreverCat(db,t,antigo,novo){
  db.lancs.forEach(function(l){if(l.sub!=='fat'&&l.tipo===t&&l.cat===antigo)l.cat=novo;});
  if(t==='e')(db.ccLancs||[]).forEach(function(l){if(l.cat===antigo)l.cat=novo;});
  db.fixos.forEach(function(f){if(f.tipo===t&&f.cat===antigo)f.cat=novo;});
  (db.ocorrs||[]).forEach(function(o){if(!o.deleted&&o.tipo===t&&o.cat===antigo)o.cat=novo;});
  var rc=db.syncRegrasCat||{};Object.keys(rc).forEach(function(k){if(k.indexOf(t+'|')===0&&rc[k]===antigo)rc[k]=novo;});
}
