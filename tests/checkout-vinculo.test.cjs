const {test}=require('node:test');
const assert=require('node:assert/strict');
const {confirmarComprador}=require('../supabase/functions/rei-catalogo-pedidos/vinculo.ts');
const contato={nome:'João Pinto',telefone:'5511987654321',recebedor:'Ana',endereco:'Rua Exemplo 10'};
const ficha={id:'a',nome:'Joao Pnto',telefone:'(11) 98765-4321',endereco:'Original'};
const sessao={perfil:'gerente',id:'g'};
const aprovar={conferi:true,remetente:'+55 11 98765-4321',compartilhado:false,acao:'criar'};
function banco(clientes=[]){
  const dados={clientes,vinculos:new Map()};
  let fila=Promise.resolve();
  function confirmar(decisao={},id='p',ator=sessao,comprador=contato){
    const executar=()=>confirmarComprador(ator,{id,comprador},{...aprovar,...decisao},async resolver=>{
      const tarefa=fila.then(()=>{
        const r=resolver(dados.clientes,dados.vinculos.get(id));
        if(r.estado==='confirmado'){
          if(r.nova) dados.clientes.push(r.nova);
          dados.vinculos.set(id,r.vinculo);
        }
        return r;
      });
      fila=tarefa.catch(()=>{});
      return tarefa;
    });
    return executar();
  }
  return {dados,confirmar};
}
test('somente gerente com conferência explícita e telefone inequívoco',async()=>{
  const b=banco();
  await assert.rejects(b.confirmar({},'p',{perfil:'atendente',id:'x'}));
  for(const d of [{conferi:false},{compartilhado:true},{compartilhado:undefined},{remetente:'11911112222'},{acao:undefined}]){
    assert.equal((await b.confirmar(d)).estado,'revisao');
  }
  assert.equal(b.dados.vinculos.size+b.dados.clientes.length,0);
  assert.equal((await banco([ficha,{...ficha,id:'b'}]).confirmar()).estado,'revisao');
});
test('grafia divergente exige conferir a ficha exata, sem sobrescrever',async()=>{
  const b=banco([Object.freeze({...ficha})]);
  const acao='vincular',clienteId='a';
  for(const d of [{},{acao,clienteId},{acao,clienteId:'b',mesmaPessoa:true}]){
    assert.equal((await b.confirmar(d)).estado,'revisao');
  }
  const r=await b.confirmar({acao,clienteId,mesmaPessoa:true});
  assert.equal(r.vinculo.clienteId,'a');
  assert.deepEqual(b.dados.clientes,[ficha]);
});
test('homônimo com telefone diferente e presente, duas confirmações do mesmo pedido',async()=>{
  const b=banco([{...ficha,nome:contato.nome,telefone:'11911112222'}]);
  const [a,c]=await Promise.all([b.confirmar(),b.confirmar()]);
  assert.deepEqual(a.vinculo,c.vinculo);
  assert.equal(b.dados.vinculos.size,1);
  assert.equal(b.dados.clientes.length,2);
  assert.deepEqual(b.dados.clientes[1],{id:a.vinculo.clienteId,nome:contato.nome,telefone:contato.telefone});
  assert.notEqual(a.vinculo.clienteId,'a');
});
test('duas intenções de criar em pedidos distintos não duplicam a ficha',async()=>{
  const b=banco();
  const rs=await Promise.all([b.confirmar({},'p'),b.confirmar({},'q')]);
  assert.deepEqual(rs.map(r=>r.estado),['confirmado','revisao']);
  assert.equal(b.dados.clientes.length,1);
});
