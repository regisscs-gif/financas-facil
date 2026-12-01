// core/ciclo.js — ciclo financeiro (calendário ou personalizado com dia útil e âncoras).
// Todas as funções recebem o cfg (db.cfg). Âncoras provisórias da prévia de import/sync
// entram como um cfg sobreposto: cfgComAncoras(cfg, {mk: data}).
//
// Ciclo custom (diaInicio=25): ciclo "Maio" = 25/abr a 24/mai. O início de cada ciclo é:
//   1) a âncora gravada em cfg.iniCiclo[mk] (dia em que o salário caiu de fato), senão
//   2) a regra: dia diaInicio do mês anterior, recuado p/ o dia útil anterior quando cai em
//      fim de semana/feriado (cfg.anteciparUtil, padrão ligado). Ex.: 25/10/2026 é domingo →
//      o ciclo de Novembro começa em 23/10 (sexta) e o de Outubro termina em 22/10.
// O fim de um ciclo é sempre o dia anterior ao início do seguinte (sem buracos/sobreposição).
// Comparações são SEMPRE por string YYYY-MM-DD (Date com meia-noite × meio-dia quebrava o último dia).

import {pad,mesKey,ymd,addDiasStr,difDias,ehDiaUtil} from './datas.js';

export const ANCORA_JANELA=7; // dias em torno do início-regra em que um depósito de salário ancora o ciclo

var _cache={};

export function cicloCustom(cfg){var c=cfg||{};return c.modelo==='custom'&&c.diaInicio>1;}

// cfg com âncoras provisórias por cima das gravadas (não altera o cfg recebido).
export function cfgComAncoras(cfg,tmp){
  if(!tmp)return cfg;
  return Object.assign({},cfg,{iniCiclo:Object.assign({},(cfg&&cfg.iniCiclo)||{},tmp)});
}

// Início do ciclo (m,y) pela regra, sem âncora.
export function cicloIniRegra(cfg,m,y){
  var s=ymd(new Date(y,m-1,cfg.diaInicio,12));
  if(cfg.anteciparUtil!==false){for(var g=0;g<10&&!ehDiaUtil(s);g++)s=addDiasStr(s,-1);}
  return s;
}
export function cicloIniAncora(cfg,mk){return((cfg&&cfg.iniCiclo)||{})[mk]||null;}
function cicloIni(cfg,m,y){return cicloIniAncora(cfg,mesKey(m,y))||cicloIniRegra(cfg,m,y);}

// {ini,fim} do ciclo (m,y) como strings YYYY-MM-DD (m 0-based; aceita -1/12, normaliza).
// Fonte única dos limites de ciclo — não recalcular com dd>=diaInicio em outro lugar.
export function getCicloStr(cfg,m,y){
  var n=new Date(y,m,1);m=n.getMonth();y=n.getFullYear();
  if(!cicloCustom(cfg))return{ini:y+'-'+pad(m+1)+'-01',fim:ymd(new Date(y,m+1,0,12))};
  var nm=m+1,ny=y;if(nm>11){nm=0;ny++;}
  var mk=mesKey(m,y),mk2=mesKey(nm,ny);
  var k=mk+'|'+cfg.diaInicio+'|'+(cfg.anteciparUtil===false?0:1)+'|'+(cicloIniAncora(cfg,mk)||'')+'|'+(cicloIniAncora(cfg,mk2)||'');
  return _cache[k]||(_cache[k]={ini:cicloIni(cfg,m,y),fim:addDiasStr(cicloIni(cfg,nm,ny),-1)});
}
export function getCiclo(cfg,m,y){var c=getCicloStr(cfg,m,y);return{ini:new Date(c.ini+'T12:00:00'),fim:new Date(c.fim+'T12:00:00')};}

export function pertenceCiclo(cfg,dataStr,m,y){
  var c=getCicloStr(cfg,m,y);
  return dataStr>=c.ini&&dataStr<=c.fim;
}

// mesKey do CICLO a que uma data pertence (não o mês-calendário cru). Ex.: no ciclo custom
// dia 25, um débito de 25/09 pertence ao ciclo de Outubro → "2026-10". Usado na supressão de
// fixos, que deve casar com o mês em que o fixo é exibido (fixosVigentes do ciclo).
export function cicloMesKey(cfg,dataStr){
  var p=dataStr.split('-'),y=+p[0],m=+p[1]-1;
  for(var j=0;j<=2;j++){var d=new Date(y,m+j,1);if(pertenceCiclo(cfg,dataStr,d.getMonth(),d.getFullYear()))return mesKey(d.getMonth(),d.getFullYear());}
  return mesKey(m,y);
}

// Âncora no salário real: depósito de receita (80–125% do maior fixo de receita do ciclo)
// até ANCORA_JANELA dias antes/depois do início-regra de um ciclo → sugere iniciar o ciclo
// no dia do depósito. itens: [{data,val,tipo,desc}]. Uma sugestão por ciclo (valor mais próximo).
export function sugerirAncorasCiclo(cfg,fixos,itens){
  if(!cicloCustom(cfg))return[];
  var best={};
  itens.forEach(function(r){
    if(r.tipo!=='r'||!r.data)return;
    var p=r.data.split('-');
    for(var j=0;j<=2;j++){
      var d=new Date(+p[0],+p[1]-1+j,1),m=d.getMonth(),y=d.getFullYear(),mk=mesKey(m,y);
      var regra=cicloIniRegra(cfg,m,y),dif=difDias(r.data,regra);
      if(Math.abs(dif)>ANCORA_JANELA)continue;
      var fx=null;fixos.forEach(function(f){if(f.tipo==='r'&&f.ini<=mk&&(f.fim===null||f.fim>mk)&&(!fx||f.val>fx.val))fx=f;});
      if(!fx||r.val<fx.val*0.8||r.val>fx.val*1.25)continue;
      if(r.data===((cfg.iniCiclo||{})[mk]||regra))continue; // já começa nesse dia
      var dv=Math.abs(r.val-fx.val);
      if(!best[mk]||dv<best[mk]._dv)best[mk]={mk:mk,data:r.data,regra:regra,desc:r.desc,val:r.val,checked:true,_dv:dv};
    }
  });
  return Object.keys(best).sort().map(function(k){return best[k];});
}

// {mk: data} das sugestões de âncora marcadas (para cfgComAncoras durante a prévia).
export function ancorasMarcadas(sug){
  var o={};(sug||[]).forEach(function(a){if(a.checked)o[a.mk]=a.data;});
  return o;
}
// Grava as âncoras marcadas em db.cfg.iniCiclo. Devolve ['mk=data', ...] das gravadas.
export function gravarAncoras(db,sug){
  var gravadas=[];
  (sug||[]).forEach(function(a){if(!a.checked)return;db.cfg.iniCiclo=db.cfg.iniCiclo||{};db.cfg.iniCiclo[a.mk]=a.data;gravadas.push(a.mk+'='+a.data);});
  return gravadas;
}
