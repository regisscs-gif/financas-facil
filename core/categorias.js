// core/categorias.js — uso e reescrita de categorias em todas as fontes e meses.
// sub='fat' fica de fora: a categoria dele é fixa ('Cartão de Crédito'), regerada por syncFaturas.

// Emoji por nome de categoria (o app mostra; a API devolve em /v1/categorias).
export const EMO={
  // Receitas
  'Salário':'💰','Salario':'💰','Renda':'💰','Renda Extra':'💼',
  'Freelance':'💻','Consultoria':'💼','Serviço Prestado':'💼',
  'Investimentos':'📈','Dividendos':'📊','Rendimentos':'📊',
  'Aluguel Recebido':'🏘️','Bônus':'🎁','Bonus':'🎁','Reembolso':'🔄',
  // Moradia
  'Moradia':'🏠','Aluguel':'🏠','Condomínio':'🏢','Condominio':'🏢',
  'IPTU':'🏛️','Financiamento':'🏦','Hipoteca':'🏦',
  'Luz':'💡','Energia':'💡','Água':'💧','Agua':'💧',
  'Gás':'🔥','Gas':'🔥','Internet':'🌐','TV':'📺',
  'Manutenção':'🔧','Manutencao':'🔧','Reforma':'🔨',
  // Alimentação
  'Alimentação':'🍔','Alimentacao':'🍔','Supermercado':'🛒','Mercado':'🛒',
  'Restaurante':'🍽️','Lanchonete':'🌮','Delivery':'🛵',
  'Padaria':'🥐','Café':'☕','Cafe':'☕','Bar':'🍺','Bebidas':'🍺',
  // Transporte
  'Transporte':'🚗','Combustível':'⛽','Combustivel':'⛽','Gasolina':'⛽',
  'Uber':'🚕','Táxi':'🚕','Taxi':'🚕','Pedágio':'🛣️','Pedagio':'🛣️',
  'Estacionamento':'🅿️','Ônibus':'🚌','Onibus':'🚌','Metrô':'🚇','Metro':'🚇',
  'Moto':'🏍️','Bicicleta':'🚲','Sem Parar':'🛣️',
  // Saúde
  'Saúde':'💊','Saude':'💊','Farmácia':'💊','Farmacia':'💊',
  'Médico':'🏥','Medico':'🏥','Dentista':'🦷','Plano de Saúde':'🏥',
  'Academia':'🏋️','Psicólogo':'🧠','Psicologo':'🧠','Exame':'🔬',
  // Educação
  'Educação':'📚','Educacao':'📚','Curso':'🎓','Livros':'📖',
  'Faculdade':'🏫','Escola':'🏫','Treinamento':'🎓',
  // Lazer
  'Lazer':'🎉','Entretenimento':'🎬','Cinema':'🎬','Shows':'🎵','Música':'🎵',
  'Streaming':'📺','Games':'🎮','Viagem':'✈️','Hotel':'🏨',
  'Esporte':'⚽','Passeio':'🌳','Festa':'🎊',
  // Vestuário / Beleza
  'Vestuário':'👕','Vestuario':'👕','Roupas':'👗','Calçados':'👟','Calcados':'👟',
  'Beleza':'💄','Higiene':'🧴','Cabeleireiro':'💇','Barbearia':'✂️',
  // Assinaturas / Digital
  'Assinaturas':'📱','Assinatura':'📱','Celular':'📱','Telefone':'📱',
  // Impostos / Seguros
  'Impostos':'📋','Imposto':'📋','Taxas':'📋','IOF':'📋',
  'Seguro':'🛡️','Seguros':'🛡️',
  // Pet
  'Pet':'🐾','Animais':'🐾','Veterinário':'🐾','Veterinario':'🐾',
  // Presentes / Doações
  'Presente':'🎁','Presentes':'🎁','Doação':'❤️','Doacao':'❤️',
  // Outros / CC
  'Outros':'📦','Cartão de Crédito':'💳',
};

// Emoji de uma categoria: nome exato, senão a primeira chave (≥4 letras) contida no nome.
export function emo(c){
  if(!c)return'📁';
  if(EMO[c])return EMO[c];
  var cl=c.toLowerCase(),keys=Object.keys(EMO);
  for(var i=0;i<keys.length;i++){var k=keys[i].toLowerCase();if(k.length>=4&&cl.includes(k))return EMO[keys[i]];}
  return'📁';
}

export function catsDoTipo(db,t){return t==='r'?(db.catsR||[]):(db.catsE||[]);}

// Categorias genéricas que a categorização automática (Pluggy, extrato, fatura) devolve →
// equivalentes que o usuário costuma ter. A 1ª que existir na lista dele vence.
const SINONIMOS={
  'Alimentação':['Alimentação','Supermercado','Mercado','Restaurante'],
  'Transporte':['Transporte','Combustível','Carro','Uber'],
  'Moradia':['Moradia','Casa - Custos','Casa','Aluguel'],
  'Saúde':['Saúde','Farmácia'],
  'Lazer':['Lazer','Assinaturas','Viagem'],
  'Educação':['Educação','Escola','Curso'],
  'Vestuário':['Vestuário','Roupas'],
  'Impostos':['Impostos','Imposto','Taxas'],
  'Salário':['Salário','Salario','Renda'],
  'Investimentos':['Investimentos','Investimento','Rendimentos'],
  'Freelance':['Freelance','Renda Extra'],
};
// Garante que a categoria existe na lista do tipo (inv 20): a própria, um sinônimo,
// 'Outros' ou, por fim, a última da lista. Nunca cria categoria nem devolve uma removida.
export function catValida(db,t,cat){
  var arr=catsDoTipo(db,t);
  if(!arr.length||arr.indexOf(cat)>=0)return cat;
  var sin=SINONIMOS[cat]||[];
  for(var i=0;i<sin.length;i++)if(arr.indexOf(sin[i])>=0)return sin[i];
  return arr.indexOf('Outros')>=0?'Outros':arr[arr.length-1];
}

// Quantos registros usam a categoria (lançamentos, cartão, fixos e ocorrências de edição).
export function contarCatUso(db,t,cat){
  var n=0;
  db.lancs.forEach(function(l){if(l.sub!=='fat'&&l.tipo===t&&l.cat===cat)n++;});
  if(t==='e')(db.ccLancs||[]).forEach(function(l){if(l.cat===cat)n++;});
  db.fixos.forEach(function(f){if(f.tipo===t&&f.cat===cat)n++;});
  (db.ocorrs||[]).forEach(function(o){if(!o.deleted&&o.tipo===t&&o.cat===cat)n++;});
  return n;
}

// Reescreve a categoria (antigo→novo) em todos os registros e nas regras aprendidas da sync.
export function reescreverCat(db,t,antigo,novo){
  db.lancs.forEach(function(l){if(l.sub!=='fat'&&l.tipo===t&&l.cat===antigo)l.cat=novo;});
  if(t==='e')(db.ccLancs||[]).forEach(function(l){if(l.cat===antigo)l.cat=novo;});
  db.fixos.forEach(function(f){if(f.tipo===t&&f.cat===antigo)f.cat=novo;});
  (db.ocorrs||[]).forEach(function(o){if(!o.deleted&&o.tipo===t&&o.cat===antigo)o.cat=novo;});
  var rc=db.syncRegrasCat||{};Object.keys(rc).forEach(function(k){if(k.indexOf(t+'|')===0&&rc[k]===antigo)rc[k]=novo;});
}
