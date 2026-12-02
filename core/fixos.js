// core/fixos.js — contas fixas versionadas por gid (ini/fim em mesKey) + ocorrências por mês.
// fixosVigentes NÃO é cycle-aware de propósito: fixos aparecem pelo mês-calendário do ciclo exibido.

import {mesKey,pad} from './datas.js';
import {getCicloStr} from './ciclo.js';

// Versão vigente de cada gid no mês (sem aplicar ocorrências): {gid: fixo}.
export function versoesVigentes(db,mk){
  var base={};
  db.fixos.forEach(function(f){if(f.ini<=mk&&(f.fim===null||f.fim>mk)){if(!base[f.gid]||f.ini>base[f.gid].ini)base[f.gid]=f;}});
  return base;
}

// Fixos ativos no mês (m 0-based), com a ocorrência do mês por cima (edição pontual ou supressão).
export function fixosVigentes(db,m,y){
  var mk=mesKey(m,y),base=versoesVigentes(db,mk);
  var result=[];
  Object.keys(base).forEach(function(gid){
    var f=base[gid],ov=db.ocorrs.find(function(o){return o.gid===+gid&&o.mk===mk;});
    if(ov){if(!ov.deleted)result.push({gid:+gid,desc:ov.desc,val:ov.val,dia:ov.dia,cat:ov.cat,tipo:ov.tipo,override:true});}
    else result.push({gid:f.gid,desc:f.desc,val:f.val,dia:f.dia,cat:f.cat,tipo:f.tipo,override:false});
  });
  return result;
}

// Data de vencimento de um fixo (dia do cadastro) DENTRO da janela do ciclo mk ('YYYY-MM'). Ciclo calendário: o dia
// no próprio mês. Ciclo custom (ex.: 2026-11 = 23/10–24/11): o dia no mês do ciclo se cair na janela, senão no mês
// anterior (dia 28 → 28/10). Dia maior que o mês = último dia. Âncora que encurta a janela e deixa o dia de fora:
// o limite mais próximo. (Antes a API devolvia mk+dia, que caía no ciclo seguinte.)
export function vencimentoFixo(cfg,mk,dia){
  var y=+mk.slice(0,4),m=+mk.slice(5,7)-1,d=dia||1;
  function noMes(mm,yy){var n=new Date(yy,mm,1,12);mm=n.getMonth();yy=n.getFullYear();
    return yy+'-'+pad(mm+1)+'-'+pad(Math.min(d,new Date(yy,mm+1,0,12).getDate()));}
  var d1=noMes(m,y),c=getCicloStr(cfg,m,y);
  if(d1>=c.ini&&d1<=c.fim)return d1;
  var d0=noMes(m-1,y);
  if(d0>=c.ini&&d0<=c.fim)return d0;
  return d0<c.ini?c.ini:c.fim;
}
