// core/comandos.js — alterações com nome. A tela e a API chamam os MESMOS comandos.
// Cada comando recebe (db, args), valida, aplica no db (in place), garante os invariantes
// (ex.: syncFaturas depois de mexer em cartão) e devolve:
//   {ok:true, log:[acao, dados], ...resultado}   ou   {ok:false, erro:'codigo', mensagem:'texto'}
// Quem chama persiste (salvar no app; update com rev=eq. na API) e registra o log.

import {syncFaturas} from './cartoes.js';
import {catsDoTipo,contarCatUso,reescreverCat} from './categorias.js';
import {aplicarTriagem,fixoSup,syncFxKey,donoFixo,idsDoCandidato} from './importacao.js';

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
  if(catsDoTipo(db,a.origem==='cc'?'e':alvo.tipo).indexOf(a.cat)<0)return erro('cat_inexistente','Categoria "'+a.cat+'" não existe');
  var serie=alvo.sub==='pa'&&alvo.pid!=null;
  if(serie)arr.forEach(function(x){if(x.sub==='pa'&&x.pid===alvo.pid)x.cat=a.cat;});
  else alvo.cat=a.cat;
  if(a.origem==='cc')syncFaturas(db);
  return{ok:true,serie:serie,log:['recat',{origem:a.origem,id:a.id,cat:a.cat,serie:serie}]};
}

// Compra de cartão: de quem é o gasto ('eu' conta como despesa; 'fam' é a reembolsar).
// Parcela muda a série inteira (mesmo pid), como recategorizar.
export function definirTitular(db,a){
  if(a.titular!=='eu'&&a.titular!=='fam')return erro('parametro_invalido','titular deve ser "eu" ou "fam"');
  var alvo=(db.ccLancs||[]).find(function(x){return x.id===a.id;});
  if(!alvo)return erro('nao_encontrado','Compra '+a.id+' não encontrada');
  var serie=alvo.sub==='pa'&&alvo.pid!=null;
  if(serie)db.ccLancs.forEach(function(x){if(x.sub==='pa'&&x.pid===alvo.pid)x.titular=a.titular;});
  else alvo.titular=a.titular;
  syncFaturas(db);
  return{ok:true,serie:serie,log:['titular',{id:a.id,titular:a.titular,serie:serie}]};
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

// Registro de autoria de quem alterou fora da tela (Smith pela API, scripts): o app mostra no
// Log de atividade e num aviso na 1ª abertura depois. Guarda as 50 últimas.
export function registrarAutoria(db,autor,desc,ts){
  db.ajustesExternos=(db.ajustesExternos||[]).slice(-49).concat([{ts:ts,desc:desc,autor:autor}]);
}

// Resolve UM item da lista "a classificar" (POST /v1/pendentes/{id}/resolver). Mesma regra da
// triagem do app (aplicarTriagem com só este candidato): importa (conta/cartão, parcelamento
// replicado), baixa o fixo no ciclo certo, aprende regras, ou memoriza como ignorado.
//   a = {cands, fixosSup, id, acao:'importar'|'ignorar', cat?, titular?:'eu'|'fam',
//        fixo?: {gid,mk}|null, lembrar?, hoje, agora, autor}
// cands/fixosSup = os mesmos da leitura (todas as linhas abertas, sem âncoras provisórias).
// fixo omitido = mantém o vínculo automático (regra/valor exato), como "Importar" na tela;
// null = sem fixo. Não mexe na marca d'água (ela avança quando o item entra na lista).
export function resolverPendente(db,a){
  var c=(a.cands||[]).find(function(x){return x.plId===a.id||(x.plIds||[]).indexOf(a.id)>=0;});
  if(!c)return erro('nao_encontrado','Item '+a.id+' não está na lista a classificar');
  if(a.acao!=='importar'&&a.acao!=='ignorar')return erro('parametro_invalido','acao deve ser "importar" ou "ignorar"');
  var fixosSup=a.fixosSup||[];
  if(a.acao==='ignorar'){c.checked=false;}
  else{
    c.checked=true;
    var tipoCat=c.target==='cc'?'e':c.tipo;
    if(a.cat!=null){
      if(catsDoTipo(db,tipoCat).indexOf(a.cat)<0)return erro('categoria_invalida','Categoria "'+a.cat+'" não existe para '+(tipoCat==='r'?'receita':'despesa'));
      c.cat=a.cat;
    }
    if(a.titular!=null){
      if(c.target!=='cc')return erro('parametro_invalido','titular só vale para compra de cartão');
      if(a.titular!=='eu'&&a.titular!=='fam')return erro('parametro_invalido','titular deve ser "eu" ou "familia"');
      c.titular=a.titular;
    }
    if(a.fixo===null){c.fx=null;c.fxSrc=null;}
    else if(a.fixo!==undefined){
      if(c.target!=='lancs')return erro('parametro_invalido','fixo só vale para lançamento de conta');
      var k=syncFxKey(a.fixo.gid,a.fixo.mk),f=fixoSup(fixosSup,k);
      if((db.ocorrs||[]).some(function(o){return o.gid===+a.fixo.gid&&o.mk===a.fixo.mk&&o.deleted;}))return erro('fixo_ja_pago','Esse fixo já está baixado no ciclo '+a.fixo.mk);
      if(!f||f.tipo!==c.tipo||f.mk!==c._mk)return erro('fixo_invalido','Fixo '+a.fixo.gid+' não está disponível no ciclo '+c._mk+' para este lançamento');
      var dono=donoFixo(a.cands,k,a.cands.indexOf(c));
      if(dono)return erro('fixo_ocupado','Esse fixo já está sugerido para outro item ('+dono.plId+')');
      c.fx=k;c.fxSrc='manual';
    }
    if(c.fx&&a.cat==null){var fv=fixoSup(fixosSup,c.fx);if(fv)c.cat=fv.cat;}
    c.lembrar=a.lembrar!==false;
  }
  var nidAntes=db.nid,marca=db.pluggyLastSync;
  var r=aplicarTriagem(db,[c],fixosSup,[],a.hoje);
  if(marca===undefined)delete db.pluggyLastSync;else db.pluggyLastSync=marca;
  var autor=a.autor||'api';
  // (as linhas sub='fat' também ganham id novo — o syncFaturas as recria — e não são deste item)
  var novos=db.lancs.filter(function(l){return l.id>=nidAntes&&l.sub!=='fat';}).concat((db.ccLancs||[]).filter(function(l){return l.id>=nidAntes;}));
  novos.forEach(function(l){l.autor=autor;});
  var fx=c.fx?fixoSup(fixosSup,c.fx):null;
  var desc=(a.acao==='importar'?'importou':'ignorou')+' "'+c.desc+'" ('+(Math.round(c.val*100)/100).toFixed(2).replace('.',',')+')'+(fx?' → fixo '+fx.desc:'');
  registrarAutoria(db,autor,desc,a.agora);
  return{ok:true,ids:idsDoCandidato(c),resolucao:a.acao==='importar'?'importado':'ignorado',
    criados:novos.map(function(l){return{origem:db.lancs.indexOf(l)>=0?'conta':'cartao',id:l.id};}),
    fixo:fx?{gid:fx.gid,mk:fx.mk,descricao:fx.desc}:null,categoria:a.acao==='importar'?c.cat:null,
    log:['pluggy_resolver',{id:a.id,acao:a.acao,autor:autor,criados:novos.length}]};
}
