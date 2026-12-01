// core/cartoes.js — janela de fatura, gastos por fatura e os lançamentos agregados sub='fat'.
// Invariantes: syncFaturas(db) depois de QUALQUER mudança em db.ccLancs/db.cartoes;
// totais do usuário só somam titular==='eu' ('fam' é a reembolsar, nunca despesa dele).

import {MESES,mesKey,avanca} from './datas.js';

// Janela de compras da fatura (m,y) de um cartão: dia seguinte ao fechamento anterior até o fechamento.
export function periodoFatura(cc,m,y){
  var dF=cc.fecha||10;
  var lastFim=new Date(y,m+1,0).getDate();
  var lastIni=new Date(y,m,0).getDate();
  var dFim=Math.min(dF,lastFim);
  var dIni=Math.min(dF,lastIni)+1;
  var ini=new Date(y,m-1,dIni);
  var fim=new Date(y,m,dFim,23,59,59);
  return {ini:ini,fim:fim};
}

// Compras da fatura (m,y): pela data dentro da janela, ou forçadas por fatMk (compra lançada atrasada).
export function gastosCC(db,ccId,m,y){
  var cc=db.cartoes.find(function(c){return c.id===ccId;});
  if(!cc)return[];
  var mk=mesKey(m,y);
  var p=periodoFatura(cc,m,y);
  return db.ccLancs.filter(function(l){
    if(l.ccId!==ccId)return false;
    if(l.fatMk)return l.fatMk===mk;
    var d=new Date(l.data+'T12:00:00');
    return d>=p.ini&&d<=p.fim;
  });
}
export function totalFaturaEu(db,ccId,m,y){return gastosCC(db,ccId,m,y).filter(function(l){return l.titular==='eu';}).reduce(function(s,l){return s+l.val;},0);}

// Recria todos os lançamentos sub='fat' (um por cartão+fatura, só a parte 'eu', no vencimento).
// Altera o db recebido (db.lancs, db.nid) e o devolve.
export function syncFaturas(db){
  db.lancs=db.lancs.filter(function(l){return l.sub!=='fat';});
  var combos={};
  db.ccLancs.forEach(function(l){
    var cc=db.cartoes.find(function(c){return c.id===l.ccId;});if(!cc)return;
    if(l.fatMk){combos[l.ccId+':'+l.fatMk]={ccId:l.ccId,m:+l.fatMk.split('-')[1]-1,y:+l.fatMk.split('-')[0]};return;}
    var parts=l.data.split('-');var ey=+parts[0],em0=+parts[1]-1;
    for(var delta=-1;delta<=2;delta++){
      var tm=em0+delta,ty=ey;
      if(tm<0){tm+=12;ty--;}if(tm>11){tm-=12;ty++;}
      var p=periodoFatura(cc,tm,ty);var d=new Date(l.data+'T12:00:00');
      if(d>=p.ini&&d<=p.fim){combos[l.ccId+':'+mesKey(tm,ty)]={ccId:l.ccId,m:tm,y:ty};break;}
    }
  });
  Object.keys(combos).forEach(function(key){
    var c=combos[key];var cc=db.cartoes.find(function(x){return x.id===c.ccId;});if(!cc)return;
    var total=totalFaturaEu(db,c.ccId,c.m,c.y);if(total<=0)return;
    var lastDayV=new Date(c.y,c.m+2,0).getDate();var dV=Math.min(cc.vence||1,lastDayV);
    var venceData=avanca(c.y,c.m+2,dV,0);
    var desc='Fatura '+cc.nome+' '+MESES[c.m].substr(0,3)+'/'+c.y;
    db.lancs.push({id:db.nid++,desc:desc,val:total,data:venceData,cat:'Cartão de Crédito',tipo:'e',sub:'fat',ccId:c.ccId,ccMk:mesKey(c.m,c.y)});
  });
  return db;
}
