// core/comandos.js — alterações com nome. A tela e a API chamam os MESMOS comandos.
// Cada comando recebe (db, args), valida, aplica no db (in place), garante os invariantes
// (ex.: syncFaturas depois de mexer em cartão) e devolve:
//   {ok:true, log:[acao, dados], ...resultado}   ou   {ok:false, erro:'codigo', mensagem:'texto'}
// Quem chama persiste (salvar no app; update com rev=eq. na API) e registra o log.

import {syncFaturas} from './cartoes.js';
import {catsDoTipo,contarCatUso,reescreverCat} from './categorias.js';
import {aplicarTriagem} from './importacao.js';

function erro(codigo,mensagem){return{ok:false,erro:codigo,mensagem:mensagem};}
function tipoValido(t){return t==='r'||t==='e';}

// Recategoriza um lançamento de conta ('lanc') ou de cartão ('cc'). Parcela: a série inteira (pid).
export function recategorizar(db,a){
  if(a.origem!=='lanc'&&a.origem!=='cc')return erro('origem_invalida','origem deve ser "lanc" ou "cc"');
  if(!a.cat)return erro('cat_obrigatoria','Informe a categoria');
  var arr=a.origem==='lanc'?db.lancs:(db.ccLancs||[]);
  var alvo=arr.find(function(x){return x.id===a.id;});
  if(!alvo)return erro('nao_encontrado','Lançamento '+a.id+' não encontrado');
  if(alvo.sub==='fat')return erro('fatura','A categoria da fatura é fixa (Cartão de Crédito)');
  var serie=alvo.sub==='pa'&&alvo.pid!=null;
  if(serie)arr.forEach(function(x){if(x.sub==='pa'&&x.pid===alvo.pid)x.cat=a.cat;});
  else alvo.cat=a.cat;
  if(a.origem==='cc')syncFaturas(db);
  return{ok:true,serie:serie,log:['recat',{origem:a.origem,id:a.id,cat:a.cat,serie:serie}]};
}

export function adicionarCategoria(db,a){
  var v=(a.cat||'').trim();
  if(!tipoValido(a.tipo))return erro('tipo_invalido','tipo deve ser "r" ou "e"');
  if(!v)return erro('cat_obrigatoria','Informe o nome');
  var arr=catsDoTipo(db,a.tipo);
  if(arr.indexOf(v)>=0)return erro('duplicada','Já existe');
  arr.push(v);
  return{ok:true,log:['cat_add',{tipo:a.tipo,cat:v}]};
}

// Renomeia em todas as fontes e meses (sem mesclar: o nome novo não pode existir no tipo).
export function renomearCategoria(db,a){
  var novo=(a.para||'').trim(),arr=catsDoTipo(db,a.tipo);
  if(!tipoValido(a.tipo))return erro('tipo_invalido','tipo deve ser "r" ou "e"');
  if(!novo)return erro('cat_obrigatoria','Informe o nome');
  if(novo===a.de)return{ok:true,inalterado:true,log:null};
  if(arr.indexOf(novo)>=0)return erro('duplicada','Já existe uma categoria com esse nome.');
  var idx=arr.indexOf(a.de);if(idx<0)return erro('nao_encontrado','Categoria "'+a.de+'" não existe');
  arr[idx]=novo;
  reescreverCat(db,a.tipo,a.de,novo);
  return{ok:true,log:['cat_rename',{tipo:a.tipo,de:a.de,para:novo}]};
}

// Exclui; se houver registros usando, exige `para` (outra categoria do mesmo tipo) e move tudo.
export function excluirCategoria(db,a){
  if(!tipoValido(a.tipo))return erro('tipo_invalido','tipo deve ser "r" ou "e"');
  var arr=catsDoTipo(db,a.tipo),afetados=contarCatUso(db,a.tipo,a.cat),para=null;
  if(afetados>0){
    para=a.para;
    if(!para)return erro('destino_obrigatorio','Escolha a categoria de destino.');
    if(para===a.cat||arr.indexOf(para)<0)return erro('destino_invalido','Destino deve ser outra categoria do mesmo tipo');
    reescreverCat(db,a.tipo,a.cat,para);
  }
  var idx=arr.indexOf(a.cat);if(idx>=0)arr.splice(idx,1);
  return{ok:true,afetados:afetados,para:para,log:['cat_del',{tipo:a.tipo,cat:a.cat,afetados:afetados,movidoPara:para}]};
}

// Aplica a triagem da sincronização (ver core/importacao.js → aplicarTriagem).
export function importarTriagem(db,a){
  if(!a.hoje)return erro('hoje_obrigatorio','Informe a data de hoje');
  var cands=a.cands||[];
  if(!cands.length)return erro('vazio','Nada para processar.');
  var r=aplicarTriagem(db,cands,a.fixosSup||[],a.ancoras||[],a.hoje);
  return Object.assign({ok:true,log:['pluggy_merge',{lancs:r.lancs,cc:r.cc,fixosSup:r.fixosSup,ignorados:r.ignorados,ancoras:r.ancoras.length,regras:r.regras}]},r);
}
