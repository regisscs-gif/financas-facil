// core/importacao.js — sincronização Pluggy: candidatos, dedup, regras aprendidas, vínculo
// débito↔fixo e a aplicação da triagem (o miolo do antigo confirmarMergeSync).
//
// Camadas de dedup: (a) Pluggy×Pluggy por plId (+ pluggySeen, pluggyIgnored); (b) Pluggy×existente
// por data+valor (syncDVKey; nomes diferem entre fontes) → "possível duplicata" desmarcada;
// (c) parcelas de cartão por ccParcKey (independe da data).
// Direção: conta (BANK) = sinal do amount; cartão (CREDIT) = sempre despesa, exceto pagamento/
// estorno detectado por palavra-chave (sinal e type não são confiáveis no cartão).
//
// Candidato de conta (target 'lancs') carrega _mk (ciclo, já com as âncoras marcadas) e
// fx = 'gid|mk' do fixo que ele pagou (fxSrc: 'regra' aprendida · 'auto' valor exato único ·
// 'manual'). fixosSup = fixos dos ciclos que vieram da conta ({gid,mk,desc,val,cat,tipo,fora}).

import {pad,addDiasStr} from './datas.js';
import {cfgComAncoras,cicloMesKey,ancorasMarcadas,gravarAncoras} from './ciclo.js';
import {fixosVigentes} from './fixos.js';
import {dkNorm,ccParcKey,ccParcKeyParts} from './parcelas.js';
import {catsDoTipo,catValida} from './categorias.js';
import {syncFaturas} from './cartoes.js';

export function mapCatPluggy(plCat,desc,tipo){
  var c=(plCat||'').toLowerCase();
  if(tipo==='r'){
    if(/salary|paycheck|payroll|retirement|pension/.test(c))return 'Salário';
    if(/invest|interest|dividend|yield/.test(c))return 'Investimentos';
    if(/freelanc|self-?employ/.test(c))return 'Freelance';
    return 'Outros';
  }
  if(/rent|mortgage|housing|condomin|real estate|home/.test(c))return 'Moradia';
  if(/electric|water|gas bill|utilit|telecom|internet|phone|mobile|cable/.test(c))return 'Moradia';
  if(/food|drink|restaurant|supermarket|grocer|bar|coffee|fast food/.test(c))return 'Alimentação';
  if(/transport|fuel|gas station|taxi|ride|uber|parking|toll|mobility|public transport/.test(c))return 'Transporte';
  if(/health|pharmac|doctor|hospital|dentist|medical|gym|fitness/.test(c))return 'Saúde';
  if(/stream|entertain|movie|game|leisure|travel|hotel|music|video|hobby/.test(c))return 'Lazer';
  if(/educat|school|course|book|tuition/.test(c))return 'Educação';
  if(/cloth|apparel|shoe|fashion/.test(c))return 'Vestuário';
  return 'Outros';
}
export function isCardPaymentPl(cat,desc){
  var s=((cat||'')+' '+(desc||'')).toLowerCase();
  return /credit card payment|pagamento.*fatura|fatura.*cart|pagto.*cart/.test(s);
}
// Dedup contra dados existentes por DATA + VALOR (nomes variam entre extrato e Pluggy).
export function syncDVKey(data,val){return data+'|'+Math.round(Math.abs(val)*100);}
export function shiftMonth(ds,k){var p=(ds||'').split('-');var d=new Date(+p[0],(+p[1]-1)+k,+p[2]);return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate());}
export function syncTol(v){return Math.max(v*0.02,1);}
export function syncFxKey(gid,mk){return gid+'|'+mk;}
// Chave de regra aprendida: descrição sem prefixo de meio de pagamento, sem números, até 3 palavras.
// Ex.: "Pagamento de Pix QR Code CLARO" → "claro".
export function regraKey(desc){
  var s=dkNorm(desc).replace(/^(pagamento de |pagto |pag )?(pix qr ?code|qr ?code pix|pix|boleto|ted|doc|tef)( enviad[oa]| recebid[oa])?\s+/,'');
  s=s.replace(/[^a-z ]+/g,' ').replace(/\s+/g,' ').trim();
  return s.split(' ').slice(0,3).join(' ');
}

// ── O que sincronizar (app e sync agendada aplicam as mesmas regras) ──
export const SYNC_BUFFER_PADRAO=10; // recuo padrão (dias) p/ pegar lançamentos que o Open Finance adiciona com atraso
export function syncBufferDias(db){var n=(db.pluggyBufferDias==null)?SYNC_BUFFER_PADRAO:db.pluggyBufferDias;return Math.max(0,Math.min(90,n|0));}
// Data "a partir de": última sync menos o recuo (capta retroativos; importados/ignorados são
// deduzidos por plId), ou 90 dias atrás na primeira vez.
export function janelaSync(db,hoje){
  return db.pluggyLastSync?addDiasStr(db.pluggyLastSync,-syncBufferDias(db)):addDiasStr(hoje,-90);
}
// Contas Pluggy configuradas para importar (BANK incluir / CREDIT com cartão != ignore).
export function contasImportaveis(db){
  var accs=db.pluggyAccs||{};
  return Object.keys(accs).filter(function(k){var a=accs[k];if(!a||!a.configurado)return false;return a.tipo==='CREDIT'?a.ccId!=='ignore':!!a.incluir;});
}
// Marca cada conta devolvida pela sync com o banco (nome da conexão ou o que o usuário deu à
// conta) e o item de origem — usados para criar a conta do app e agrupar a triagem.
export function prepararContas(db,itemId,item,accounts){
  var banco=(db.pluggyItemNames&&db.pluggyItemNames[itemId])||(item&&item.connector)||'Banco';
  (accounts||[]).forEach(function(a){var cfg=(db.pluggyAccs||{})[a.id]||{};a.banco=(a.type!=='CREDIT'&&cfg.nome)?cfg.nome:banco;a.plItemId=itemId;});
  return accounts;
}

// Índices do que já existe: plIds consumidos/ignorados e chaves data+valor (→ descrição).
export function indicesSync(db){
  var existing={},existDV={};
  db.lancs.forEach(function(l){if(l.plId)existing[l.plId]=true;if(l.sub!=='fat')existDV[syncDVKey(l.data,l.val)]=l.desc;});
  db.ccLancs.forEach(function(l){if(l.plId)existing[l.plId]=true;existDV[syncDVKey(l.data,l.val)]=l.desc;});
  if(db.pluggySeen)Object.keys(db.pluggySeen).forEach(function(p){existing[p]=true;});
  if(db.pluggyIgnored)Object.keys(db.pluggyIgnored).forEach(function(p){existing[p]=true;}); // "não importar" memorizados
  return{existing:existing,existDV:existDV};
}

// Transações da Pluggy → candidatos. Parcelamento no cartão vira UM candidato por compra
// (installmentGroup), replicado em N parcelas na aplicação.
export function buildSyncCandidates(db,data,existing,existDV){
  var out=[],skipped=0,groups={};
  var accById={};(data.accounts||[]).forEach(function(a){accById[a.id]=a;});
  var cfg=db.pluggyAccs||{};
  (data.transactions||[]).forEach(function(t){
    if(t.plId&&existing[t.plId]){skipped++;return;} // já mesclado antes (mesmo plId)
    var val=Math.abs(t.amount);
    var isCred=(t.accountType==='CREDIT');
    var inst=(t.installment&&t.installment.total>1)?t.installment:null;
    if(isCred&&inst){
      // A descrição já traz o nº da parcela (ex.: "SunoM12/12") → remove p/ agrupar.
      var base=(t.description||'').replace(/\s*\d{1,2}\/\d{1,2}\s*$/,'').trim()||t.description;
      var gk=t.accountId+'|'+dkNorm(base)+'|'+inst.total+'|'+Math.round(val*100);
      if(!groups[gk]){
        groups[gk]={accountId:t.accountId,desc:base,val:val,total:inst.total,
          cat:catValida(db,'e',mapCatPluggy(t.category,base,'e')),repN:inst.n,repDate:t.date,plIds:[]};
        out.push({__group:gk});
      }
      var g=groups[gk];g.plIds.push(t.plId);
      if(inst.n<g.repN){g.repN=inst.n;g.repDate=t.date;}
      return;
    }
    var dv=existDV&&existDV[syncDVKey(t.date,val)]; // mesmo dia + mesmo valor de um lançamento existente
    if(isCred){
      var s=((t.category||'')+' '+(t.description||'')).toLowerCase();
      var isPay=isCardPaymentPl(t.category,t.description)||/estorno|refund|reversal|devolu|cashback|chargeback/.test(s);
      var flag=dv?'ja_existe':(isPay?'card_credit':null);
      out.push({target:'cc',accountId:t.accountId,desc:t.description,val:val,data:t.date,
        cat:catValida(db,'e',mapCatPluggy(t.category,t.description,'e')),titular:'eu',ccId:(cfg[t.accountId]||{}).ccId,
        plId:t.plId,flag:flag,dupOf:dv||null,checked:!flag});
    }else{
      var tipo=(t.amount<0)?'e':'r';
      var f=dv?'ja_existe':(isCardPaymentPl(t.category,t.description)?'card_payment':null);
      var acc=accById[t.accountId]||{};
      out.push({target:'lancs',tipo:tipo,desc:t.description,val:val,data:t.date,
        cat:catValida(db,tipo,mapCatPluggy(t.category,t.description,tipo)),plId:t.plId,flag:f,dupOf:dv||null,checked:!f,
        plAccId:t.accountId,banco:acc.banco||'Banco',plItemId:acc.plItemId});
    }
  });
  out=out.map(function(o){
    if(!o.__group)return o;
    var g=groups[o.__group];var firstDate=shiftMonth(g.repDate,-(g.repN-1));
    return {target:'cc',accountId:g.accountId,desc:g.desc,val:g.val,data:firstDate,cat:g.cat,titular:'eu',ccId:(cfg[g.accountId]||{}).ccId,
      installmentGroup:{total:g.total,firstDate:firstDate},plIds:g.plIds,plId:g.plIds[0],flag:null,checked:true};
  });
  return {candidates:out,skipped:skipped};
}

// Categoria aprendida em triagens anteriores (chave tipo|regraKey), se ainda for uma categoria válida.
export function aplicarRegrasCat(db,cands){
  var rc=db.syncRegrasCat||{};
  cands.forEach(function(c){
    var t=c.target==='cc'?'e':c.tipo,k=rc[t+'|'+regraKey(c.desc)];
    if(k&&catsDoTipo(db,t).indexOf(k)>=0){c.cat=k;c.catRegra=true;}
    c.catOrig=c.cat;c.lembrar=true;
  });
  return cands;
}

export function fixoSup(fixosSup,k){return fixosSup.find(function(f){return syncFxKey(f.gid,f.mk)===k;});}
export function donoFixo(cands,k,exceto){return cands.find(function(c,i){return c.fx===k&&i!==exceto;});}

// Fixos dos ciclos que vieram da conta (com as âncoras marcadas aplicadas). Preserva "pago por
// fora" (de anteriores) e vínculos manuais que ainda valem; refaz os automáticos.
// Altera os candidatos (c._mk, c.fx) e devolve a nova lista de fixos.
export function montarFixosSup(db,cands,ancoras,anteriores){
  var fora={};(anteriores||[]).forEach(function(f){if(f.fora)fora[syncFxKey(f.gid,f.mk)]=true;});
  var cfg=cfgComAncoras(db.cfg,ancorasMarcadas(ancoras)),mks={};
  cands.forEach(function(c){if(c.target==='lancs'&&c.data){c._mk=cicloMesKey(cfg,c.data);mks[c._mk]=true;}});
  var fixosSup=[];
  Object.keys(mks).sort().forEach(function(mk){
    var p=mk.split('-'),m=parseInt(p[1])-1,y=parseInt(p[0]);
    fixosVigentes(db,m,y).filter(function(f){return f.tipo==='e'||f.tipo==='r';}).forEach(function(f){
      fixosSup.push({gid:f.gid,mk:mk,desc:f.desc,val:f.val,cat:f.cat,tipo:f.tipo,fora:!!fora[syncFxKey(f.gid,mk)]});
    });
  });
  cands.forEach(function(c){
    if(!c.fx)return;var f=fixoSup(fixosSup,c.fx);
    if(c.fxSrc!=='manual'||!f||f.mk!==c._mk){c.fx=null;c.fxSrc=null;}
  });
  autoVincular(db,cands,fixosSup);
  return fixosSup;
}

// Vínculos automáticos: 1) regra aprendida (valor até ±30% do previsto, p/ não ligar
// "Pix Fulano 2.500" ao fixo de 250); 2) valor exato, candidato único dos dois lados.
export function autoVincular(db,cands,fixosSup){
  var regras=db.syncRegrasFixo||{};
  var bank=cands.filter(function(c){return c.target==='lancs'&&!c.flag&&c.checked;});
  bank.forEach(function(c){
    if(c.fx)return;var g=regras[regraKey(c.desc)];if(!g)return;
    var k=syncFxKey(g,c._mk),f=fixoSup(fixosSup,k);
    if(!f||f.fora||f.tipo!==c.tipo||donoFixo(cands,k)||c.val<f.val*0.7||c.val>f.val*1.3)return;
    c.fx=k;c.fxSrc='regra';c.cat=f.cat;
  });
  fixosSup.forEach(function(f){
    var k=syncFxKey(f.gid,f.mk);if(f.fora||donoFixo(cands,k))return;
    var hits=bank.filter(function(c){return !c.fx&&c.tipo===f.tipo&&c._mk===f.mk&&Math.abs(c.val-f.val)<0.005;});
    if(hits.length!==1)return;var c=hits[0];
    var outros=fixosSup.filter(function(x){return x.tipo===c.tipo&&x.mk===c._mk&&!x.fora&&Math.abs(c.val-x.val)<0.005&&!donoFixo(cands,syncFxKey(x.gid,x.mk));});
    if(outros.length===1){c.fx=k;c.fxSrc='auto';c.cat=f.cat;}
  });
}

// Fixos sugeridos p/ um débito ainda sem vínculo: mesmo ciclo/tipo, livres, valor dentro de 2%/R$1.
export function sugestoesFixo(c,cands,fixosSup){
  if(c.target!=='lancs'||c.flag||c.fx)return[];
  return fixosSup.filter(function(f){return f.tipo===c.tipo&&f.mk===c._mk&&!f.fora&&!donoFixo(cands,syncFxKey(f.gid,f.mk))&&Math.abs(c.val-f.val)<=syncTol(f.val);})
    .sort(function(a,z){return Math.abs(c.val-a.val)-Math.abs(c.val-z.val);});
}

// Fixo pago → ocorr deleted (sub) no mês do CICLO (f.mk = cicloMesKey — invariante 16).
// subVal = valor real que pagou (0 = pago por fora).
export function suprimirFixo(db,gid,mk,subVal){
  var idx=db.ocorrs.findIndex(function(o){return o.gid===gid&&o.mk===mk;});
  var ov={id:idx>=0?db.ocorrs[idx].id:db.noid++,gid:gid,mk:mk,desc:'',val:0,dia:0,cat:'',tipo:'',deleted:true,sub:true,subVal:subVal};
  if(idx>=0)db.ocorrs[idx]=ov;else db.ocorrs.push(ov);
}

// Aplica a triagem: importa os marcados (conta → db.lancs sub='imp' com contaId; cartão →
// db.ccLancs, parcelamento replicado), baixa os fixos vinculados, grava âncoras, aprende regras,
// memoriza os desmarcados em pluggyIgnored e avança a marca d'água para `hoje`.
// Altera o db; chama syncFaturas. Devolve os totais e a lista de âncoras gravadas.
export function aplicarTriagem(db,cands,fixosSup,ancoras,hoje){
  var marcados=cands.filter(function(c){return c.checked;});
  var rejeitados=cands.filter(function(c){return !c.checked;});
  if(!db.pluggySeen)db.pluggySeen={};
  if(!db.pluggyIgnored)db.pluggyIgnored={};
  if(!db.contas)db.contas=[];
  if(!db.pluggyAccs)db.pluggyAccs={};
  // Cartão (de→para) de cada conta CREDIT pela config: existente | criar | ignorar.
  var cardResolved={};
  function resolveCard(c){
    var accId=c.accountId;
    if(cardResolved[accId]!=null)return cardResolved[accId];
    var sel=(db.pluggyAccs[accId]||{}).ccId,ccId;
    if(sel==='ignore'){cardResolved[accId]='ignore';return 'ignore';}
    if(sel!=null&&sel!=='new'&&db.cartoes.some(function(x){return x.id===+sel;}))ccId=+sel;
    else{var nome=(db.pluggyAccs[accId]||{}).name||'Cartão';var nc={id:db.nid++,nome:nome,limite:0,fecha:1,vence:10};db.cartoes.push(nc);ccId=nc.id;if(db.pluggyAccs[accId])db.pluggyAccs[accId].ccId=ccId;}
    cardResolved[accId]=ccId;return ccId;
  }
  // Conta bancária por plAccId (cria com o nome do banco se faltar).
  function resolveConta(c){
    if(!c.plAccId)return null;
    var ct=db.contas.find(function(x){return x.plAccId===c.plAccId;});
    if(!ct){
      var base=c.banco||'Banco',nome=base,n=2;
      while(db.contas.some(function(x){return x.nome===nome;}))nome=base+' '+(n++); // evita nomes iguais
      ct={id:db.nid++,nome:nome,plAccId:c.plAccId,itemId:c.plItemId};db.contas.push(ct);
    }
    return ct.id;
  }
  var existParc={};db.ccLancs.forEach(function(l){var k=ccParcKey(l);if(k)existParc[k]=true;});
  var addL=0,addC=0,nSup=0;
  marcados.forEach(function(c){
    c.cat=catValida(db,c.target==='lancs'?c.tipo:'e',c.cat); // pendente antigo pode trazer categoria já removida
    if(c.target==='lancs'){
      var nl={id:db.nid++,desc:c.desc,val:c.val,data:c.data,cat:c.cat,tipo:c.tipo,sub:'imp',plId:c.plId,contaId:resolveConta(c),csvKey:c.data+'|'+c.desc+'|'+c.val};
      db.lancs.push(nl);addL++;
      if(c.fx){var fx=fixoSup(fixosSup,c.fx);if(fx){nl.subGid=fx.gid;suprimirFixo(db,fx.gid,fx.mk,nl.val);nSup++;}}
      return;
    }
    var ccId=resolveCard(c);
    if(ccId==='ignore')return;
    if(c.installmentGroup){
      var g=c.installmentGroup,pid='pl'+ccId+'§'+dkNorm(c.desc)+'§'+g.total;
      for(var i=1;i<=g.total;i++){
        var d=shiftMonth(g.firstDate,i-1),key=ccParcKeyParts(ccId,c.desc,c.val,i,g.total);
        if(existParc[key])continue; // já existe (manual ou sync anterior)
        db.ccLancs.push({id:db.nid++,ccId:ccId,desc:c.desc,val:c.val,data:d,cat:c.cat,titular:c.titular||'eu',
          sub:'pa',pn:i,pt:g.total,pid:pid,plId:(i===1?c.plId:undefined),csvKey:d+'|'+c.desc+'|'+c.val});
        existParc[key]=true;addC++;
      }
      (c.plIds||[]).forEach(function(p){if(p)db.pluggySeen[p]=true;});
      return;
    }
    db.ccLancs.push({id:db.nid++,ccId:ccId,desc:c.desc,val:c.val,data:c.data,cat:c.cat,titular:c.titular||'eu',
      sub:'av',plId:c.plId,csvKey:c.data+'|'+c.desc+'|'+c.val});addC++;
  });
  var ancorasGravadas=gravarAncoras(db,ancoras);
  // Fixos marcados "pago por fora" (sem lançamento nesta triagem): suprime sem vínculo.
  fixosSup.forEach(function(f){if(f.fora&&!donoFixo(cands,syncFxKey(f.gid,f.mk))){suprimirFixo(db,f.gid,f.mk,0);nSup++;}});
  // Aprende: descrição → fixo (vínculos com "lembrar") e descrição → categoria (trocada à mão, sem fixo).
  if(!db.syncRegrasFixo)db.syncRegrasFixo={};
  if(!db.syncRegrasCat)db.syncRegrasCat={};
  var nReg=0;
  marcados.forEach(function(c){
    var k=regraKey(c.desc);if(!k)return;
    if(c.fx&&c.lembrar!==false){var f=fixoSup(fixosSup,c.fx);if(f&&db.syncRegrasFixo[k]!==f.gid){db.syncRegrasFixo[k]=f.gid;nReg++;}}
    else if(!c.fx&&c.cat&&c.cat!==c.catOrig){var t=c.target==='cc'?'e':c.tipo;if(db.syncRegrasCat[t+'|'+k]!==c.cat){db.syncRegrasCat[t+'|'+k]=c.cat;nReg++;}}
  });
  // Desmarcados → memória de "não importar" (não reaparecem na próxima sync).
  var nIgn=0;
  rejeitados.forEach(function(c){
    var ids=(c.plIds&&c.plIds.length)?c.plIds:(c.plId?[c.plId]:[]);
    ids.forEach(function(p){if(p&&!db.pluggyIgnored[p]){db.pluggyIgnored[p]={desc:c.desc,val:c.val,data:c.data,target:c.target};nIgn++;}});
  });
  // Marca d'água avança só com a triagem concluída: a próxima sync parte desta data.
  db.pluggyLastSync=hoje;
  syncFaturas(db);
  return{lancs:addL,cc:addC,fixosSup:nSup,ignorados:nIgn,ancoras:ancorasGravadas,regras:nReg};
}

// ── Lista "a classificar" persistida (tabela pendentes) ──
// A linha guarda a transação bruta + a conta; os candidatos são remontados na leitura.

// Linhas novas a partir do retorno da sync (data = {accounts, transactions}), sem as que já
// estão no pacotão (existing = indicesSync(db).existing). Contas precisam trazer banco/plItemId.
export function linhasPendentes(data,existing){
  var accById={};(data.accounts||[]).forEach(function(a){accById[a.id]=a;});
  var vistos={},out=[];
  (data.transactions||[]).forEach(function(t){
    if(!t.plId||existing[t.plId]||vistos[t.plId])return;
    vistos[t.plId]=true;
    var a=accById[t.accountId]||{};
    out.push({pl_id:t.plId,item_id:a.plItemId||null,conta:{id:t.accountId,type:a.type||t.accountType,banco:a.banco||null,plItemId:a.plItemId||null},transacao:t});
  });
  return out;
}
// Linhas pendentes → o formato que buildSyncCandidates recebe.
export function dadosDePendentes(linhas){
  var accs={},txs=[];
  linhas.forEach(function(r){
    var c=r.conta||{};if(c.id&&!accs[c.id])accs[c.id]={id:c.id,type:c.type,banco:c.banco||'Banco',plItemId:c.plItemId};
    txs.push(r.transacao);
  });
  return{accounts:Object.keys(accs).map(function(k){return accs[k];}),transactions:txs};
}
// pl_ids das linhas que o pacotão já resolveu (importadas, vistas ou ignoradas).
export function pendentesJaResolvidos(linhas,existing){
  return linhas.filter(function(r){return existing[r.pl_id];}).map(function(r){return r.pl_id;});
}
// Ids de transação Pluggy de um candidato (parcelamento agrupado tem vários).
export function idsDoCandidato(c){return(c.plIds&&c.plIds.length)?c.plIds.filter(Boolean):(c.plId?[c.plId]:[]);}
