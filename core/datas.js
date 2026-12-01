// core/datas.js — datas como texto YYYY-MM-DD, meses, feriados e dia útil.
// Sem DOM, sem fetch, sem estado além de memo puro. Roda no navegador, no Deno e no Node.
// Convenção: m é 0-based (Janeiro = 0), exceto em avanca(), que recebe m1 1-based.

export const MESES = ['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho','Agosto','Setembro','Outubro','Novembro','Dezembro'];
export const MABR = ['Jan','Fev','Mar','Abr','Mai','Jun','Jul','Ago','Set','Out','Nov','Dez'];

export function pad(n){return n<10?'0'+n:''+n;}
export function mesKey(m,y){return y+'-'+pad(m+1);}
// m1 é 1-based (Janeiro = 1); o construtor Date recebe 0-based.
export function avanca(y,m1,d,j){var dt=new Date(y,m1-1+j,d);return dt.getFullYear()+'-'+pad(dt.getMonth()+1)+'-'+pad(dt.getDate());}
export function ymd(d){return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate());}
export function addDiasStr(s,n){var d=new Date(s+'T12:00:00');d.setDate(d.getDate()+n);return ymd(d);}
export function difDias(a,b){return Math.round((new Date(a+'T12:00:00')-new Date(b+'T12:00:00'))/86400000);}

// "Hoje" num fuso dado (o servidor roda em UTC; o app é de America/Sao_Paulo).
export function hojeEm(fuso,agora){
  var p=new Intl.DateTimeFormat('en-CA',{timeZone:fuso||'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(agora||new Date());
  var v={};p.forEach(function(x){v[x.type]=x.value;});
  return v.year+'-'+v.month+'-'+v.day;
}

// Feriados nacionais (bancos fechados): fixos + Carnaval (seg/ter), Sexta-feira Santa e Corpus Christi.
var _feriados={};
export function feriadosBR(y){
  if(_feriados[y])return _feriados[y];
  var a=y%19,b=Math.floor(y/100),c=y%100,d=Math.floor(b/4),e=b%4,f=Math.floor((b+8)/25),g=Math.floor((b-f+1)/3),
      h=(19*a+b-d-g+15)%30,i=Math.floor(c/4),k=c%4,l=(32+2*e+2*i-h-k)%7,m=Math.floor((a+11*h+22*l)/451),
      mes=Math.floor((h+l-7*m+114)/31),dia=((h+l-7*m+114)%31)+1;
  var pascoa=y+'-'+pad(mes)+'-'+pad(dia),set={};
  ['01-01','04-21','05-01','09-07','10-12','11-02','11-15','12-25'].forEach(function(x){set[y+'-'+x]=true;});
  if(y>=2024)set[y+'-11-20']=true; // Consciência Negra (Lei 14.759/2023)
  [-48,-47,-2,60].forEach(function(n){set[addDiasStr(pascoa,n)]=true;});
  return(_feriados[y]=set);
}
export function ehDiaUtil(s){var w=new Date(s+'T12:00:00').getDay();return w!==0&&w!==6&&!feriadosBR(+s.slice(0,4))[s];}
