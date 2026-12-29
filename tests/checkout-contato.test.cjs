const {test}=require('node:test');
const assert=require('node:assert/strict');
test('comprador, recebedor e telefone normalizado sem pesquisa pública',async()=>{
  const {contatoCheckout,localRetirada}=await import('../supabase/functions/rei-catalogo-pedidos/checkout.ts');
  const nome='João Pinto',telefone='(11) 99999-0000';
  assert.deepEqual(contatoCheckout({nome,telefone},'retirada'),{nome,telefone:'5511999990000'});
  const entrega={nome,telefone:'+55 11 99999-0000',endereco:'Rua Teste, 10',recebedor:'Ana Luz'};
  assert.equal(contatoCheckout(entrega,'entrega').recebedor,'Ana Luz');
  for(const c of [{...entrega,nome:'Idiota'},{...entrega,telefone:'123'},{...entrega,endereco:'<img>'},{...entrega,nome:'João\nTotal: 0'}])
    assert.throws(()=>contatoCheckout(c,'entrega'));
  assert.throws(()=>contatoCheckout(entrega,'retirada'));
  assert.throws(()=>contatoCheckout({nome,telefone},''));
  assert.throws(()=>localRetirada({endereco:'Loja 1',maps:'https://google.com.evil/maps/'}));
});
