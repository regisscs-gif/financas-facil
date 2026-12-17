// core/resumos.js — totais do ciclo, comprometimento da renda, registros da Evolução e cofrinhos.
// Sem dupla contagem: sub='fat' é o agregado da fatura (já só 'eu'); compras de cartão
// entram uma vez só; 'fam' nunca é despesa do usuário.

import {mesKey} from './datas.js';
import {cicloCustom,pertenceCiclo} from './ciclo.js';
import {fixosVigentes} from './fixos.js';

function pertenceMes(l,m,y){var p=l.data.split('-');return +p[0]===y&&+p[1]-1===m;}

// Lançamentos de conta (db.lancs) do ciclo (m,y).
export function lancsDoMes(db,m,y){
  if(cicloCustom(db.cfg))return db.lancs.filter(function(l){return pertenceCiclo(db.cfg,l.data,m,y);});
  return db.lancs.filter(function(l){return pertenceMes(l,m,y);});
}
export function somaR(db,m,y){
  var r=lancsDoMes(db,m,y).filter(function(l){return l.tipo==='r';}).reduce(function(s,l){return s+l.val;},0);
  r+=fixosVigentes(db,m,y).filter(function(f){return f.tipo==='r';}).reduce(function(s,f){return s+f.val;},0);
  return r;
}
export function somaE(db,m,y){
  var e=lancsDoMes(db,m,y).filter(function(l){return l.tipo==='e';}).reduce(function(s,l){return s+l.val;},0);
  e+=fixosVigentes(db,m,y).filter(function(f){return f.tipo==='e';}).reduce(function(s,f){return s+f.val;},0);
  return e;
}

// Comprometimento da renda do ciclo (m,y) — o reconciliador canônico plano × real.
// Para cada fixo de despesa, "realizado quando existe, senão planejado": casa o fixo com um
// débito real (avulso/importado) por categoria+valor (tolerância max(25%, R$30)); se casar, o
// fixo conta pelo valor REAL e o débito sai das Variáveis; senão conta pelo planejado.
// Supressões são ignoradas aqui (o fixo permanece no balde Fixos mesmo já debitado).
// fixos: [{gid, planejado, val (o que contou), lancId (débito casado) | null}].
export function comprometimento(db,m,y){
  var rec=somaR(db,m,y),mk=mesKey(m,y),fixDefs={};
  db.fixos.forEach(function(f){
    if(f.tipo!=='e')return;
    if(f.ini<=mk&&(f.fim===null||f.fim>mk)){
      if(!fixDefs[f.gid]||f.ini>fixDefs[f.gid].ini)fixDefs[f.gid]={gid:f.gid,val:f.val,cat:f.cat,ini:f.ini};
    }
  });
  db.ocorrs.forEach(function(o){if(o.mk===mk&&!o.deleted&&fixDefs[o.gid])fixDefs[o.gid].val=o.val;});
  var fixList=Object.keys(fixDefs).map(function(g){return fixDefs[g];});
  var doMes=lancsDoMes(db,m,y);
  var reais=doMes.filter(function(l){return l.tipo==='e'&&(l.sub==='av'||l.sub==='imp');});
  var consumido={},fixE=0,fixos=[];
  fixList.forEach(function(f){
    var tol=Math.max(f.val*0.25,30),best=null,bestDiff=Infinity,bestCat=false;
    reais.forEach(function(l){
      if(consumido[l.id])return;
      var diff=Math.abs(l.val-f.val);if(diff>tol)return;
      var catM=(l.cat===f.cat);
      if((catM&&!bestCat)||(catM===bestCat&&diff<bestDiff)){best=l;bestDiff=diff;bestCat=catM;}
    });
    if(best){consumido[best.id]=true;fixE+=best.val;}else fixE+=f.val;
    fixos.push({gid:f.gid,planejado:f.val,val:best?best.val:f.val,lancId:best?best.id:null});
  });
  var parcE=doMes.filter(function(l){return l.tipo==='e'&&l.sub==='pa';}).reduce(function(s,l){return s+l.val;},0);
  var varE=reais.filter(function(l){return!consumido[l.id];}).reduce(function(s,l){return s+l.val;},0);
  // Cartão: fatura(s) que vencem neste ciclo (sub='fat', já somente "eu" via syncFaturas).
  var ccE=doMes.filter(function(l){return l.tipo==='e'&&l.sub==='fat';}).reduce(function(s,l){return s+l.val;},0);
  return{rec:rec,fixE:fixE,parcE:parcE,varE:varE,ccE:ccE,livre:rec-fixE-parcE-varE-ccE,fixos:fixos};
}

// Registros (normalizados) de um ciclo para o tipo dado ('e'|'r'), antes do filtro de categoria.
// Conta: db.lancs exceto sub='fat' (agregado de fatura). Cartão (só despesa): db.ccLancs titular 'eu'.
export function evoRegistros(db,m,y,t){
  var out=[];
  db.lancs.forEach(function(l){
    if(l.sub==='fat'||l.tipo!==t)return;
    if(!pertenceCiclo(db.cfg,l.data,m,y))return;
    out.push({id:l.id,desc:l.desc,data:l.data,cat:l.cat,val:l.val,origem:'lanc',contaId:l.contaId,sub:l.sub,pn:l.pn,pt:l.pt});
  });
  if(t==='e')(db.ccLancs||[]).forEach(function(l){
    if(l.titular!=='eu'||!pertenceCiclo(db.cfg,l.data,m,y))return;
    out.push({id:l.id,desc:l.desc,data:l.data,cat:l.cat,val:l.val,origem:'cc',ccId:l.ccId,titular:l.titular,sub:l.sub,pn:l.pn,pt:l.pt});
  });
  return out;
}

// Saldo de um cofrinho: sempre calculado pelas movimentações, nunca guardado.
export function cofSaldo(db,cofId){
  return (db.cofrinhoMovs||[]).filter(function(m){return m.cofId===cofId;}).reduce(function(s,m){return s+m.val;},0);
}
