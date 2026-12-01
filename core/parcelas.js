// core/parcelas.js — identidade de parcelas (cartão e avulsas), séries e reconciliação
// parcela avulsa × pagamento real. Parcelas nunca são apagadas na reconciliação: a parcela
// fica pago:true e absorve o débito importado (uma linha só, sem dupla contagem).

import {avanca} from './datas.js';

// Normaliza descrição p/ dedup: minúsculas, sem acento, sem espaços extras.
export function dkNorm(s){return (s||'').normalize('NFD').replace(/[̀-ͯ]/g,'').toLowerCase().replace(/\s+/g,' ').trim();}
export function normTxt(s){return (s||'').normalize('NFD').replace(/[̀-ͯ]/g,'').toLowerCase().trim();}
// Chave de dedup de lançamento de cartão NÃO-parcelado (data|desc normalizada|valor).
export function ccDKey(data,desc,val){return data+'|'+dkNorm(desc)+'|'+(Math.round(Math.abs(val)*100)/100);}
// Chave de identidade de parcela (desc normalizada), independente da data.
export function ccParcKeyParts(ccId,base,val,pn,pt){return ccId+'§'+dkNorm(base)+'§'+(Math.round(Math.abs(val)*100)/100)+'§'+pn+'/'+pt;}
// Identidade de uma parcela de cartão, independente da data (p/ dedup robusto).
// Reconhece tanto o formato novo (sub='pa' + pn/pt) quanto o antigo (sufixo " I N/T" no desc).
export function ccParcKey(l){
  if(l.sub==='pa'&&l.pn&&l.pt)return ccParcKeyParts(l.ccId,l.desc,l.val,l.pn,l.pt);
  var m=(l.desc||'').match(/\sI(\d+)\/(\d+)$/);
  if(m)return ccParcKeyParts(l.ccId,l.desc.replace(/\sI\d+\/\d+$/,'').trim(),l.val,m[1],m[2]);
  return null;
}
// Extrai parcela do lançamento "Desc I N/T" → {pn,pt,base} ou null.
export function parseParcLanc(lanc){
  var m=(lanc||'').match(/\bI(\d{1,2})\/(\d{1,2})$/i);
  if(!m)return null;
  var pn=parseInt(m[1],10),pt=parseInt(m[2],10);
  if(pt>1&&pn>=1&&pn<=pt)return{pn:pn,pt:pt,base:lanc.replace(/\s*I\d{1,2}\/\d{1,2}$/i,'').trim()};
  return null;
}
// Calcula dados de parcela + parcelas futuras (pn+1..pt) p/ uma linha de fatura importada.
export function parcelaFatura(lancamento,data,valor,existingParc,ccId){
  var p=parseParcLanc(lancamento);
  if(!p)return{isParcela:false,pn:0,pt:0,baseDesc:lancamento,futureDates:[]};
  var dpp=data.split('-'),fy=+dpp[0],fm=+dpp[1],fd=+dpp[2],futuras=[];
  for(var fk=1;fk<=p.pt-p.pn;fk++){
    var fdata=avanca(fy,fm,fd,fk),fpn=p.pn+fk,flanc=p.base+' I'+fpn+'/'+p.pt;
    futuras.push({data:fdata,lancamento:flanc,csvKey:fdata+'|'+flanc+'|'+valor,pn:fpn,pt:p.pt,
      dup:!!existingParc[ccParcKeyParts(ccId,p.base,valor,fpn,p.pt)]});
  }
  return{isParcela:true,pn:p.pn,pt:p.pt,baseDesc:p.base,futureDates:futuras};
}

export function parcBaseDesc(desc){return (desc||'').replace(/\s*\(\d+\/\d+\)\s*$/,'').trim();}
export function mesAbs(s){var p=(s||'').split('-');return (+p[0])*12+(+p[1]);}

// Parcela avulsa pendente (sub='pa', !pago) que casa com um débito real.
// Casa por VALOR (~2%/R$1) + MÊS (±1). Descrição contida e categoria só ranqueiam — o débito
// do banco muitas vezes não traz o nome do parcelamento (ex: "PIX TRANSF FOCA").
export function matchParcelaPendente(db,desc,val,dataStr,usadas,cat){
  var nd=normTxt(desc),dAbs=mesAbs(dataStr),best=null,bestScore=-1;
  db.lancs.forEach(function(l){
    if(l.sub!=='pa'||l.pago||l.tipo!=='e')return;
    if(usadas&&usadas[l.id])return;
    if(Math.abs(l.val-val)>Math.max(l.val*0.02,1))return;
    var diff=Math.abs(mesAbs(l.data)-dAbs);
    if(diff>1)return;
    var nb=normTxt(parcBaseDesc(l.desc));
    var score=(nb&&nd.indexOf(nb)>=0?4:0)+(cat&&l.cat===cat?2:0)+(1-diff);
    if(score>bestScore){best=l;bestScore=score;}
  });
  return best;
}

// Séries de parcelas avulsas (db.lancs sub='pa') agrupadas por pid. Uma parcela conta como
// paga quando foi reconciliada (pago) ou quando a data já passou (data <= hoje).
export function seriesParcelas(db,hoje){
  var grupos={};
  db.lancs.filter(function(l){return l.sub==='pa';}).forEach(function(l){
    if(!grupos[l.pid])grupos[l.pid]={pid:l.pid,desc:l.desc.replace(/ \(\d+\/\d+\)$/,''),pt:l.pt,val:l.val,cat:l.cat,items:[],total:l.total};
    grupos[l.pid].items.push(l);
  });
  return Object.keys(grupos).map(function(k){
    var g=grupos[k],pagas=g.items.filter(function(l){return l.pago||l.data<=hoje;}).length;
    var datas=g.items.map(function(l){return l.data;}).sort();
    g.pagas=pagas;g.restantes=Math.max(0,g.pt-pagas);g.total=g.total||(g.val*g.pt);
    g.termina=datas[datas.length-1]||null;
    return g;
  });
}
