// core/fixos.js — contas fixas versionadas por gid (ini/fim em mesKey) + ocorrências por mês.
// fixosVigentes NÃO é cycle-aware de propósito: fixos aparecem pelo mês-calendário do ciclo exibido.

import {mesKey} from './datas.js';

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
