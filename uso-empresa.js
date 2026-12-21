(() => {
  'use strict';
  const dialog = document.getElementById('usoEmpresa');
  const form = dialog.querySelector('form');
  const {produto, quantidade, confirmar, fechar} = form.elements;
  const resumo = dialog.querySelector('output');
  let loja, pendente, enviando = false;
  const chave = () => 'rei:uso-pendente:' + loja;
  const atual = () => produtos.find(p => String(p.id) === produto.value);
  const livre = p => Number(p.estoque) - reservadoProprio(p.id);
  function previa() {
    const p = atual(), qtd = quantidade.valueAsNumber;
    confirmar.disabled = enviando || (!pendente && !p) || !Number.isSafeInteger(qtd) || qtd < 1 ||
      (!pendente && (qtd > livre(p) || !(p.custo > 0)));
    resumo.textContent = pendente ? 'Envio sem confirmação. Confira o registro antes de iniciar outro uso.' :
      !p ? 'Selecione um produto com estoque próprio.' :
      'Saldo após carrinho: ' + livre(p) + ' un. O servidor também verifica reservas do catálogo. ' +
      (p.custo > 0 ? 'Custo: ' + moeda(p.custo * (qtd || 0)) : 'Cadastre o custo antes de usar.');
  }
  produto.onchange = quantidade.oninput = previa;
  fechar.onclick = () => dialog.close();
  dialog.oncancel = e => { if (enviando) e.preventDefault(); };
  document.getElementById('btnUsoEmpresa').onclick = () => {
    if (!souGerente()) return toast('Só o gerente pode registrar uso da empresa');
    loja = lojaAtivaId;
    try { pendente = JSON.parse(localStorage.getItem(chave())); }
    catch { return toast('Não foi possível conferir envios pendentes neste aparelho'); }
    if (pendente && window.usosEmpresa().some(u => u.id === pendente.p_id)) {
      localStorage.removeItem(chave());
      return toast('Uso anterior confirmado. Confira a aba Uso_empresa no Excel.');
    }
    produto.replaceChildren(new Option('Selecione…',''));
    for (const p of produtos) {
      if (tipoCadastroProduto(p)==='proprio' && !p.pao && !p.isIng)
        produto.add(new Option(p.nome, p.id));
    }
    if (pendente) {
      if (![...produto.options].some(o => o.value === pendente.p_produto))
        produto.add(new Option(pendente.p_produto,pendente.p_produto));
      produto.value = pendente.p_produto;
    }
    quantidade.value = pendente?.p_qtd || 1;
    produto.disabled = quantidade.disabled = !!pendente;
    confirmar.textContent = pendente ? 'Reenviar mesma operação' : 'Confirmar uso';
    previa();
    dialog.showModal();
  };
  form.onsubmit = async e => {
    e.preventDefault();
    if (enviando || !souGerente() || loja !== lojaAtivaId) return;
    if (!window.__authPermitido || !supa || estadoLocalSujo || salvandoRemoto)
      return toast('Aguarde a sincronização do PDV');
    previa();
    if (confirmar.disabled) return;
    if (window.__compraTemRascunhoAtivo?.()) return toast("Finalize a compra em andamento antes de registrar uso");
    const pedido = pendente || {p_id:crypto.randomUUID(),p_loja:loja,
      p_produto:produto.value,p_qtd:quantidade.valueAsNumber,p_custo:Number(atual().custo)};
    enviando = fechar.disabled = confirmar.disabled = true;
    produto.disabled = quantidade.disabled = true;
    try {
      const anterior = JSON.parse(localStorage.getItem(chave()));
      if (anterior && anterior.p_id !== pedido.p_id) throw Error('Confira o envio pendente em outra aba');
      localStorage.setItem(chave(), JSON.stringify(pedido));
      const {data,error} = await supa.rpc('rei_uso_empresa',pedido);
      if (error || data?.id !== pedido.p_id) {
        if (['P0001','P0002','42501'].includes(error?.code)) {
          localStorage.removeItem(chave());
          throw Error(error.message);
        }
        throw Error('Sem confirmação. Reabra Uso da empresa para conferir ou reenviar.');
      }
      const revisao = revisaoLocal;
      const sync = await baixarDoServidor({aposUsoEmpresa:true,verificarSessao: () =>
        window.__authPermitido && souGerente() && loja === lojaAtivaId &&
        !estadoLocalSujo && !salvandoRemoto && revisaoLocal === revisao});
      if (!sync.ok || !window.usosEmpresa().some(u => u.id === pedido.p_id))
        throw Error('Uso registrado. Atualize o PDV antes de continuar.');
      localStorage.removeItem(chave());
      toast('Uso da empresa registrado • ' + moeda(data.valorTotal));
    } catch (erro) { toast(erro.message); }
    finally { enviando = fechar.disabled = false; dialog.close(); }
  };
})();

window.usosEmpresa = () => (window.registrosUsoEmpresa || []).filter(u => u.loja === lojaAtivaId);
window.abaUsoEmpresa = usos => ({
  name:'Uso_empresa',tableName:'tbUsoEmpresa',
  headers:['Data','Produto','Quantidade','Custo unitário','Custo total','Antes','Depois','Operador','ID'],
  rows:usos.map(u => ({Data:u.data,Produto:u.nome,Quantidade:u.qtd,'Custo unitário':u.valorUnit,
    'Custo total':u.valorTotal,Antes:u.antes,Depois:u.depois,Operador:u.operador,ID:u.id}))
});
