// core/migracoes.js — formato do pacotão (schemaVersion) e reparos únicos.
// Cada reparo é idempotente e guardado por uma flag db.mig*; para reaplicar depois de mudar a
// lógica, use uma flag NOVA. migrar(db) roda tudo na ordem certa — o app no init e a API antes
// de responder (a API sempre lê pela versão migrada).

import {mesKey,avanca} from './datas.js';
import {cicloCustom,cicloMesKey} from './ciclo.js';
import {fixosVigentes} from './fixos.js';
import {ccParcKey,ccParcKeyParts,ccDKey,normTxt,parcBaseDesc,mesAbs} from './parcelas.js';
import {regraKey,syncTol,suprimirFixo} from './importacao.js';

// Formato do pacotão `dados`. Mudou o formato → sobe aqui e acrescenta a migração em migrar().
export const SCHEMA_VERSION=1;

// Limpeza de formatos antigos (roda sempre): carimba o schemaVersion, remove faturas que eram
// lançamentos avulsos 'Fatura <cartão> ...' (hoje regeradas por syncFaturas) e ccPagamentos.
export function migrarDados(db){
  if((db.schemaVersion||0)<SCHEMA_VERSION)db.schemaVersion=SCHEMA_VERSION;
  var prefixes=db.cartoes.map(function(cc){return'Fatura '+cc.nome+' ';});
  db.lancs=db.lancs.filter(function(l){
    if(l.sub!=='av'||l.tipo!=='e')return true;
    return!prefixes.some(function(pre){return l.desc.startsWith(pre);});
  });
  db.ccPagamentos=[];
}

// Backfill: faturas CSV antigas gravavam a parcela como um único lançamento
// ("Desc I N/T", sem replicar futuras). Agrupa por compra (cartão+desc+valor+total),
// normaliza para sub='pa' e cria as parcelas faltantes além da maior já existente.
export function reprocessarParcelasFaturaCSV(db){
  var grupos={};
  db.ccLancs.forEach(function(l){
    var m=(l.desc||'').match(/\sI(\d+)\/(\d+)$/);
    if(!m)return;                       // só registros antigos com sufixo " I N/T"
    if(l.sub==='pa'&&l.pid)return;       // já normalizado
    var pn=parseInt(m[1],10),pt=parseInt(m[2],10);
    if(!(pt>1&&pn>=1&&pn<=pt))return;
    var base=l.desc.replace(/\sI\d+\/\d+$/,'').trim();
    var gk=l.ccId+'§'+base+'§'+l.val+'§'+pt+'§'+(l.titular||'eu');
    if(!grupos[gk])grupos[gk]={ccId:l.ccId,base:base,val:l.val,pt:pt,titular:l.titular||'eu',cat:l.cat,recs:[]};
    grupos[gk].recs.push({l:l,pn:pn});
  });
  var existId={};
  db.ccLancs.forEach(function(l){var k=ccParcKey(l);if(k)existId[k]=true;});
  var novos=[],gruposN=0,criados=0;
  Object.keys(grupos).forEach(function(gk){
    var g=grupos[gk];
    g.recs.sort(function(a,b){return a.pn-b.pn;});
    var pid=g.recs[0].l.id,temPn={};
    g.recs.forEach(function(r){
      r.l.sub='pa';r.l.pn=r.pn;r.l.pt=g.pt;r.l.pid=pid;r.l.desc=g.base; // normaliza p/ formato novo
      temPn[r.pn]=true;
    });
    gruposN++;
    var last=g.recs[g.recs.length-1];
    if(last.pn>=g.pt)return;
    var dp=last.l.data.split('-'),fy=+dp[0],fm=+dp[1],fd=+dp[2];
    for(var p=last.pn+1;p<=g.pt;p++){
      if(temPn[p])continue;
      var idk=ccParcKeyParts(g.ccId,g.base,g.val,p,g.pt);
      if(existId[idk])continue;
      existId[idk]=true;
      var fdata=avanca(fy,fm,fd,p-last.pn);
      novos.push({id:db.nid++,ccId:g.ccId,desc:g.base,val:g.val,data:fdata,cat:g.cat,titular:g.titular,
        csvKey:fdata+'|'+(g.base+' I'+p+'/'+g.pt)+'|'+g.val,sub:'pa',pn:p,pt:g.pt,pid:pid});
      criados++;
    }
  });
  if(novos.length)db.ccLancs=db.ccLancs.concat(novos);
  return{grupos:gruposN,criados:criados};
}

// Liga débitos importados/avulsos soltos às parcelas avulsas correspondentes (marca como paga).
// Se a parcela do slot estiver faltando (foi apagada na importação), recria-a a partir do débito.
export function reconciliarParcelasExistentes(db){
  var grupos={};
  db.lancs.forEach(function(l){
    if(l.sub!=='pa'||l.tipo!=='e'||!l.pid)return;
    if(!grupos[l.pid])grupos[l.pid]={pid:l.pid,pt:l.pt,val:l.val,cat:l.cat,base:parcBaseDesc(l.desc),total:l.total,items:{}};
    grupos[l.pid].items[l.pn]=l;
  });
  var gkeys=Object.keys(grupos);if(!gkeys.length)return{reconc:0,recriadas:0};
  var reais=db.lancs.filter(function(l){return (l.sub==='imp'||l.sub==='av')&&l.tipo==='e';});
  var reconc=0,recriadas=0,remover={};
  gkeys.forEach(function(gk){
    var g=grupos[gk];if(!g.base)return;
    var nb=normTxt(g.base);
    var anyPn=Object.keys(g.items)[0],anyL=g.items[anyPn];
    var baseAbs=mesAbs(anyL.data)-(+anyPn-1); // mês-abs da parcela 1/N
    reais.forEach(function(d){
      if(remover[d.id])return;
      if(Math.abs(d.val-g.val)>Math.max(g.val*0.02,1))return;
      if(normTxt(d.desc).indexOf(nb)<0&&d.cat!==g.cat)return; // desc contém o nome OU mesma categoria
      var pn=mesAbs(d.data)-baseAbs+1;
      if(pn<1||pn>g.pt)return;
      var ex=g.items[pn];
      if(ex){if(ex.pago)return;ex.pago=true;ex.pagoData=d.data;ex.data=d.data;ex.obs=d.desc;reconc++;}
      else{
        var nova={id:db.nid++,desc:g.base+' ('+pn+'/'+g.pt+')',val:g.val,data:d.data,cat:g.cat,tipo:'e',sub:'pa',pid:g.pid,pn:pn,pt:g.pt,total:(g.total||g.val*g.pt),pago:true,pagoData:d.data,obs:d.desc};
        db.lancs.push(nova);g.items[pn]=nova;recriadas++;
      }
      remover[d.id]=true;
    });
  });
  if(Object.keys(remover).length)db.lancs=db.lancs.filter(function(l){return !remover[l.id];});
  return{reconc:reconc,recriadas:recriadas};
}

// Remove lançamentos de cartão duplicados que só diferem por caixa/acento na descrição
// (ex.: fatura parcial "Mercado*mercadolivre" + fatura final "MERCADO*MERCADOLIVRE").
// Mantém o primeiro de cada identidade normalizada. Parcelas usam ccParcKey (sem data);
// demais usam ccDKey (data+desc norm+valor).
export function dedupCCLancsCase(db){
  var seen={},keep=[],removed=0;
  db.ccLancs.forEach(function(l){
    var pk=ccParcKey(l);
    var key=pk?('P§'+pk):('N§'+(l.ccId||'')+'§'+ccDKey(l.data,l.desc,l.val));
    if(seen[key]){removed++;return;}
    seen[key]=true;keep.push(l);
  });
  if(removed)db.ccLancs=keep;
  return{removidos:removed};
}

// v128: o ciclo custom passou a recuar o início p/ o dia útil anterior (fim de semana/feriado).
// Lançamentos dos dias de fronteira (ex.: salário de 23/10/2026, com 25/10 num domingo) mudaram
// de ciclo; acerta as supressões de fixo que os acompanham.
//  a) lanç vinculado (subGid) cuja supressão ficou no ciclo antigo → move a supressão p/ o novo
//     ciclo; se o antigo tiver outro débito real sem vínculo que case com o fixo, vincula-o.
//  b) lanç importado sem vínculo que entrou num ciclo onde o fixo ainda está planejado → suprime
//     e vincula (receita: 80–125% do valor; despesa: mesma categoria e até 10%).
export function migrarCicloDiaUtil(db){
  var res={movidas:0,vinculadas:0,det:[]};
  if(!cicloCustom(db.cfg))return res;
  var dI=db.cfg.diaInicio;
  function mkAntigo(s){var p=s.split('-'),y=+p[0],m=+p[1]-1;if(+p[2]>=dI){m++;if(m>11){m=0;y++;}}return mesKey(m,y);}
  function casa(l,f){return l.tipo===f.tipo&&(f.tipo==='r'?(l.val>=f.val*0.8&&l.val<=f.val*1.25):(l.cat===f.cat&&Math.abs(l.val-f.val)<=Math.max(1,f.val*0.1)));}
  function suprimir(gid,mk,l){
    suprimirFixo(db,gid,mk,l.val);
    l.subGid=gid;res.vinculadas++;res.det.push('vinc '+l.data+' '+l.desc+' '+l.val+' → fixo '+gid+' '+mk);
  }
  function melhorFixo(mk,l){
    var p=mk.split('-'),best=null;
    fixosVigentes(db,+p[1]-1,+p[0]).forEach(function(f){if(casa(l,f)&&(!best||Math.abs(l.val-f.val)<Math.abs(l.val-best.val)))best=f;});
    return best;
  }
  db.lancs.forEach(function(l){
    if(l.sub==='fat'||!l.data)return;
    var de=mkAntigo(l.data),para=cicloMesKey(db.cfg,l.data);if(de===para)return;
    if(l.subGid){
      var o=db.ocorrs.find(function(x){return x.gid===l.subGid&&x.mk===de&&x.deleted&&x.sub;});
      if(!o||db.ocorrs.some(function(x){return x.gid===l.subGid&&x.mk===para&&x.deleted;}))return;
      o.mk=para;res.movidas++;res.det.push('move fixo '+l.subGid+' '+de+'→'+para+' ('+l.data+' '+l.desc+')');
      var pd=de.split('-'),f=fixosVigentes(db,+pd[1]-1,+pd[0]).find(function(x){return x.gid===l.subGid;});if(!f)return;
      var alt=db.lancs.find(function(x){return x!==l&&x.sub==='imp'&&!x.subGid&&x.data&&cicloMesKey(db.cfg,x.data)===de&&casa(x,f);});
      if(alt)suprimir(f.gid,de,alt);
    }else if(l.sub==='imp'){
      var f2=melhorFixo(para,l);if(f2)suprimir(f2.gid,para,l);
    }
  });
  return res;
}

// v131: refaz os vínculos débito↔fixo gravados antes da v125/v129. Dois defeitos antigos:
//  1) a supressão ia para o mês-calendário do débito, não o do CICLO (dia 25 → mês seguinte),
//     deixando um ciclo sem baixa (fixo previsto + débito real = contado em dobro);
//  2) o pareamento por ordem ligava débito ao fixo errado (ex.: Claro → "Theo").
// Só atua na janela já reconciliada (do 1º ciclo com supressão/vínculo em diante). Por ciclo,
// repareia os débitos importados com os fixos vigentes: regra aprendida > valor exato (2%/R$1) >
// mesma categoria (de qualquer versão do fixo) até 60%; receita 80–125%. Conservador: uma baixa
// antiga sem novo débito correspondente é mantida (estado anterior); "pago por fora" (subVal 0)
// e exclusões manuais não são tocados.
export function repararVinculosFixos(db){
  var res={religados:0,desligados:0,novas:0,det:[]};
  var subs=db.ocorrs.filter(function(o){return o.deleted&&o.sub;});
  var ligados=db.lancs.filter(function(l){return l.subGid&&l.data;});
  if(!subs.length&&!ligados.length)return res;
  var ini=null;
  subs.forEach(function(o){if(!ini||o.mk<ini)ini=o.mk;});
  ligados.forEach(function(l){var k=cicloMesKey(db.cfg,l.data);if(!ini||k<ini)ini=k;});
  var cats={};db.fixos.forEach(function(f){(cats[f.gid]=cats[f.gid]||{})[f.cat]=true;});
  function base(mk){
    var b={};
    db.fixos.forEach(function(f){if(f.ini<=mk&&(f.fim===null||f.fim>mk)&&(!b[f.gid]||f.ini>b[f.gid].ini))b[f.gid]=f;});
    return Object.keys(b).map(function(g){return b[g];});
  }
  var hist={}; // 2ª passada: descrição que paga o mesmo fixo na maioria dos ciclos tem preferência
  function custo(l,f){
    if(l.tipo!==f.tipo||!f.val)return null;
    var rel=Math.abs(l.val-f.val)/f.val;
    if(f.tipo==='r')return(l.val>=f.val*0.8&&l.val<=f.val*1.25)?rel:null;
    if((db.syncRegrasFixo||{})[regraKey(l.desc)]===f.gid&&rel<=0.6)return -1;
    if(hist[regraKey(l.desc)]===f.gid&&rel<=0.6)return -1+rel/10;
    if(Math.abs(l.val-f.val)<=syncTol(f.val))return rel-1;
    if(cats[f.gid][l.cat]&&rel<=0.6)return rel;
    return null;
  }
  var porMk={};
  db.lancs.forEach(function(l){
    if(!l.data||!(l.sub==='imp'||l.subGid))return;
    var mk=cicloMesKey(db.cfg,l.data);if(mk<ini)return;
    (porMk[mk]=porMk[mk]||[]).push(l);
  });
  var novo,antes={};
  db.lancs.forEach(function(l){if(l.subGid)antes[l.id]=l.subGid;});
  function parear(){
    novo=[];
    Object.keys(porMk).sort().forEach(function(mk){
      var pares=[];
      base(mk).forEach(function(f){porMk[mk].forEach(function(l){var c=custo(l,f);if(c!==null)pares.push({l:l,f:f,c:c});});});
      pares.sort(function(a,b){return a.c-b.c||Math.abs(a.l.data.slice(8)-a.f.dia)-Math.abs(b.l.data.slice(8)-b.f.dia);});
      var usoL={},usoF={};
      pares.forEach(function(p){if(usoL[p.l.id]||usoF[p.f.gid])return;usoL[p.l.id]=usoF[p.f.gid]=true;novo.push({l:p.l,gid:p.f.gid,mk:mk});});
    });
  }
  parear();
  var cont={};
  novo.forEach(function(n){var k=regraKey(n.l.desc);if(!k)return;(cont[k]=cont[k]||{})[n.gid]=(cont[k][n.gid]||0)+1;});
  Object.keys(cont).forEach(function(k){
    var gs=Object.keys(cont[k]).sort(function(a,b){return cont[k][b]-cont[k][a];}),tot=0;
    gs.forEach(function(g){tot+=cont[k][g];});
    if(cont[k][gs[0]]>=2&&cont[k][gs[0]]*2>tot)hist[k]=+gs[0];
  });
  parear();
  // aplica: limpa vínculos da janela e regrava
  db.lancs.forEach(function(l){if(l.subGid&&l.data&&cicloMesKey(db.cfg,l.data)>=ini)delete l.subGid;});
  novo.forEach(function(n){
    n.l.subGid=n.gid;
    if(antes[n.l.id]!==n.gid){res.religados++;res.det.push(n.l.data+' '+n.l.desc+' '+n.l.val+': fixo '+(antes[n.l.id]||'-')+' → '+n.gid+' ('+n.mk+')');}
    var idx=db.ocorrs.findIndex(function(o){return o.gid===n.gid&&o.mk===n.mk;});
    if(idx<0||!db.ocorrs[idx].deleted)res.novas++;
    suprimirFixo(db,n.gid,n.mk,n.l.val);
  });
  Object.keys(antes).forEach(function(id){
    var l=db.lancs.find(function(x){return x.id===+id;});
    if(l&&!l.subGid){res.desligados++;res.det.push(l.data+' '+l.desc+' '+l.val+': desligado do fixo '+antes[id]);}
  });
  return res;
}

// Roda a limpeza + os reparos pendentes (cada um uma vez por conta, pela flag). Altera o db.
// Devolve {resultados: {flag: resultado}, logs: [[acao, dados]]} — quem chama decide o que logar/avisar.
export function migrar(db){
  migrarDados(db);
  var resultados={},logs=[];
  var passos=[
    ['migParcCSV',reprocessarParcelasFaturaCSV,function(r){return(r.grupos||r.criados)&&['reproc_parc_csv',{grupos:r.grupos,criados:r.criados}];}],
    ['migReconcParc2',reconciliarParcelasExistentes,function(r){return(r.reconc||r.recriadas)&&['reconc_parc_existentes',{reconc:r.reconc,recriadas:r.recriadas}];}],
    ['migDedupCase',dedupCCLancsCase,function(r){return r.removidos&&['dedup_cc_case',{removidos:r.removidos}];}],
    ['migCicloUtil1',migrarCicloDiaUtil,function(r){return(r.movidas||r.vinculadas)&&['mig_ciclo_util',{movidas:r.movidas,vinculadas:r.vinculadas,det:r.det}];}],
    ['migFixoVinc1',repararVinculosFixos,function(r){return(r.religados||r.desligados||r.novas)&&['mig_fixo_vinc',{religados:r.religados,desligados:r.desligados,novas:r.novas,det:r.det}];}],
  ];
  passos.forEach(function(p){
    if(db[p[0]])return;
    var r=p[1](db);resultados[p[0]]=r;
    var lg=p[2](r);if(lg)logs.push(lg);
    db[p[0]]=1;
  });
  return{resultados:resultados,logs:logs};
}
