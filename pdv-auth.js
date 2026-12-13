(function (global, fabrica) {
  const api = fabrica();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else global.PDVAuth = api;
})(typeof globalThis === 'object' ? globalThis : this, function () {
  'use strict';

  function lerPermissao(valor) {
    const dados = Array.isArray(valor) && valor.length === 1 ? valor[0] : valor;
    if (typeof dados?.exigido !== 'boolean' || typeof dados.verificado !== 'boolean' ||
        ![null, 'gerente', 'atendente'].includes(dados.perfil)) {
      throw new Error('O servidor não confirmou a política de acesso do PDV.');
    }
    return dados;
  }

  function criar({ cliente, criarClienteGerente, liberar, bloquear, mostrar, adotado, adotar, limparSessaoLocal = () => {}, senhaInicial = false }) {
    const auth = cliente.auth;
    let versao = 0;
    let expiracao;
    let permitido = null;
    let prepararMfa = null;
    let exigirLogin = adotado();
    let voltarLegado = false;
    let ocupado = false;
    let bloqueioManual = false;
    let senhaPendente = senhaInicial;
    let clienteGerente = null;
    let entrandoGerente = false;

    async function sairGerente() {
      const atual = clienteGerente;
      clienteGerente = null;
      if (!atual) return;
      try { await atual.auth.signOut({ scope: 'local' }); } catch (_) {}
    }

    async function entrarGerente(email, password) {
      const emailNormalizado = String(email || '').trim();
      if (!permitido?.uid) return { ok: false, mensagem: 'Entre no app antes de abrir o acesso do gerente.' };
      if (!emailNormalizado || !password || entrandoGerente) return { ok: false, mensagem: 'Informe o e-mail e a senha do gerente.' };
      if (typeof criarClienteGerente !== 'function') return { ok: false, mensagem: 'Não consegui preparar o acesso seguro do gerente.' };
      entrandoGerente = true;
      await sairGerente();
      let temporario = null;
      try {
        temporario = criarClienteGerente();
        const { data: login, error: erroLogin } = await temporario.auth.signInWithPassword({ email: emailNormalizado, password });
        if (erroLogin || !login?.session) return { ok: false, mensagem: 'E-mail ou senha do gerente inválidos.' };
        const { data: dadosPermissao, error: erroPermissao } = await temporario.rpc('rei_pdv_sessao');
        if (erroPermissao) throw erroPermissao;
        const permissao = lerPermissao(dadosPermissao);
        if (!permissao.verificado || permissao.perfil !== 'gerente') {
          return { ok: false, mensagem: 'Esta conta não está autorizada como gerente.' };
        }
        clienteGerente = temporario;
        temporario = null;
        return { ok: true };
      } catch (_) {
        return { ok: false, mensagem: 'Não consegui confirmar o acesso do gerente. Confira a conexão e tente novamente.' };
      } finally {
        if (temporario) {
          try { await temporario.auth.signOut({ scope: 'local' }); } catch (_) {}
        }
        entrandoGerente = false;
      }
    }

    async function excluirCliente(id, lojaId) {
      if (!clienteGerente) return { ok: false, mensagem: 'O acesso do gerente expirou. Entre como gerente novamente.' };
      try {
        const { data, error } = await clienteGerente.rpc('rei_cliente_excluir', {
          p_cliente_id: String(id),
          p_loja_id: String(lojaId || '')
        });
        if (error) return { ok: false, mensagem: error.message || 'O banco não confirmou a exclusão.' };
        if (!data?.ok) return { ok: false, mensagem: data?.mensagem || 'Não encontrei esse cliente na loja.' };
        return { ok: true };
      } catch (_) {
        return { ok: false, mensagem: 'Não consegui excluir o cliente no servidor. Confira a conexão e tente novamente.' };
      }
    }

    async function gravarEstadoComVendasComoGerente(parametros) {
      if (!clienteGerente) return { data: null, error: new Error('Entre novamente como gerente para excluir vendas.') };
      return clienteGerente.rpc('rei_estado_salvar_com_vendas', parametros);
    }

    async function tokenGerente() {
      const atual = clienteGerente;
      if (!atual) return '';
      try {
        const { data, error } = await atual.auth.getSession();
        if (error || clienteGerente !== atual) return '';
        return data?.session?.access_token || '';
      } catch (_) {
        return '';
      }
    }

    function suspender() {
      permitido = null;
      bloquear();
    }

    function invalidar() {
      versao++;
      clearTimeout(expiracao);
      prepararMfa = null;
      void sairGerente();
      suspender();
    }

    function mostrarLogin(mensagem = '') {
      mostrar({ etapa: 'login', voltarLegado, mensagem });
    }

    function falhou(mensagem) {
      suspender();
      mostrar({ etapa: 'falha', mensagem });
    }

    function vigiarExpiracao(sessao) {
      clearTimeout(expiracao);
      if (!sessao?.expires_at) return;
      expiracao = setTimeout(() => {
        // O supabase-js tenta renovar o JWT com o refresh token salvo. Revalidamos
        // a sessão renovada sem encerrar o acesso local nem pedir senha de novo.
        void atualizar();
      }, Math.max(0, sessao.expires_at * 1000 - Date.now()));
    }

    async function atualizar() {
      const atual = ++versao;
      const vigente = () => atual === versao;
      if (bloqueioManual) return;
      try {
        const { data, error } = await auth.getSession();
        if (!vigente()) return;
        if (error) throw error;
        let sessao = data?.session;
        if (sessao?.expires_at && sessao.expires_at * 1000 <= Date.now()) {
          if (typeof auth.refreshSession === 'function') {
            const renovacao = await auth.refreshSession();
            if (!vigente()) return;
            if (renovacao?.error) throw renovacao.error;
            sessao = renovacao?.data?.session || null;
          }
          if (sessao?.expires_at && sessao.expires_at * 1000 <= Date.now()) {
            invalidar();
            mostrarLogin('Sua sessão expirou. Entre novamente para continuar.');
            return;
          }
        }
        const { data: retorno, error: erroPolitica } = await cliente.rpc('rei_pdv_sessao');
        if (!vigente()) return;
        if (erroPolitica) throw erroPolitica;
        const politica = lerPermissao(retorno);
        const uid = sessao?.user?.id || null;
        if (!uid) {
          if (politica.exigido || exigirLogin || politica.perfil !== null) {
            suspender();
            mostrarLogin();
            return;
          }
        } else {
          exigirLogin = true;
          voltarLegado = false;
          vigiarExpiracao(sessao);
          if (!politica.perfil) {
            suspender();
            mostrar({ etapa: 'conta-sem-acesso', mensagem: 'Esta conta não tem acesso autorizado à loja.' });
            return;
          }
          if (senhaPendente) {
            suspender();
            mostrar({ etapa: 'definir-senha', mensagem: 'Escolha a senha que será usada para entrar neste PDV.' });
            return;
          }
          if (!politica.verificado) {
            suspender();
            if (prepararMfa?.uid !== uid) {
              const { data: fatores, error: erroFatores } = await auth.mfa.listFactors();
              if (!vigente()) return;
              if (erroFatores) throw erroFatores;
              const confirmado = (fatores.totp || []).find(fator => fator.status === 'verified');
              prepararMfa = { uid, fatorId: confirmado?.id || null, configuracao: null };
            }
            mostrarMfa();
            return;
          }
        }
        const anterior = permitido;
        permitido = { uid, perfil: uid ? politica.perfil : null, transicao: !politica.exigido };
        if (anterior && anterior.uid !== uid) bloquear();
        prepararMfa = null;
        const confirmado = await liberar(permitido, vigente);
        if (!vigente()) return;
        if (confirmado === false) {
          permitido = null;
          return;
        }
        if (uid) adotar();
      } catch (_) {
        if (vigente()) falhou('Não consegui confirmar o acesso no servidor. Confira a conexão e tente novamente.');
      }
    }

    function mostrarMfa(mensagem = '') {
      if (!prepararMfa) return;
      mostrar({ etapa: prepararMfa.fatorId ? 'mfa-codigo' : 'mfa-configurar', configuracao: prepararMfa.configuracao, mensagem });
    }

    function pedirLogin() {
      voltarLegado = permitido?.uid === null && permitido.transicao;
      exigirLogin = true;
      invalidar();
      mostrarLogin();
    }

    async function retomarLegado() {
      if (!voltarLegado) return;
      voltarLegado = false;
      exigirLogin = false;
      await atualizar();
    }

    async function entrar(email, password) {
      if (ocupado) return;
      ocupado = true;
      try {
        const { error } = await auth.signInWithPassword({ email, password });
        if (error) {
          mostrarLogin(error.code === 'email_not_confirmed'
            ? 'Confirme o e-mail da conta antes de entrar.' : 'Não consegui entrar. Confira o e-mail e a senha.');
          return;
        }
        exigirLogin = true;
        bloqueioManual = false;
        await atualizar();
      } catch (_) {
        mostrarLogin('Não consegui conectar. Tente novamente.');
      } finally {
        ocupado = false;
      }
    }

    async function definirSenha(password) {
      if (!senhaPendente || password.length < 12 || ocupado || bloqueioManual) return;
      ocupado = true;
      const atual = versao;
      try {
        const { error } = await auth.updateUser({ password });
        if (atual !== versao) return;
        if (error) {
          mostrar({ etapa: 'definir-senha', mensagem: 'Não consegui definir a senha. Escolha uma senha forte e diferente da anterior.' });
          return;
        }
        senhaPendente = false;
        await atualizar();
      } catch (_) {
        if (atual === versao) mostrar({ etapa: 'definir-senha', mensagem: 'Não consegui conectar para definir sua senha. Tente novamente.' });
      } finally {
        ocupado = false;
      }
    }

    async function configurar() {
      if (!prepararMfa || prepararMfa.fatorId || ocupado) return;
      ocupado = true;
      const atual = versao;
      try {
        const { data: fatores, error } = await auth.mfa.listFactors();
        if (error) throw error;
        for (const fator of fatores.all || []) {
          if (fator.factor_type === 'totp' && fator.status === 'unverified') {
            if (atual !== versao) return;
            const remocao = await auth.mfa.unenroll({ factorId: fator.id });
            if (remocao.error) throw remocao.error;
          }
        }
        if (atual !== versao) return;
        const { data, error: falha } = await auth.mfa.enroll({ factorType: 'totp', issuer: 'Rei da Chapa' });
        if (falha || !data?.id || !data.totp?.secret) throw falha || new Error('Fator incompleto');
        if (atual !== versao) return;
        prepararMfa.fatorId = data.id;
        prepararMfa.configuracao = { qr: data.totp.qr_code, segredo: data.totp.secret };
        mostrarMfa();
      } catch (_) {
        if (atual === versao) mostrarMfa('Não consegui preparar o autenticador. Tente novamente.');
      } finally {
        ocupado = false;
      }
    }

    async function confirmarCodigo(code) {
      if (!/^[0-9]{6}$/.test(code) || !prepararMfa?.fatorId || ocupado) return;
      ocupado = true;
      const atual = versao;
      try {
        const { error } = await auth.mfa.challengeAndVerify({ factorId: prepararMfa.fatorId, code });
        if (atual !== versao) return;
        if (error) {
          mostrarMfa('Código inválido ou expirado. Use o código atual do aplicativo autenticador.');
          return;
        }
        prepararMfa = null;
        await atualizar();
      } catch (_) {
        if (atual === versao) mostrarMfa('Não consegui confirmar o código. Tente novamente.');
      } finally {
        ocupado = false;
      }
    }

    async function sair() {
      if (ocupado) return;
      ocupado = true;
      exigirLogin = true;
      voltarLegado = false;
      bloqueioManual = true;
      senhaPendente = false;
      invalidar();
      mostrarLogin();
      try {
        await sairGerente();
        const resultado = await auth.signOut({ scope: 'local' });
        if (resultado?.error) throw resultado.error;
      } catch (_) {
        limparSessaoLocal();
        mostrarLogin('A sessão está bloqueada neste aparelho. Confira a conexão para entrar novamente.');
      }
      finally { ocupado = false; }
    }

    async function token() {
      const uid = permitido?.uid;
      if (!uid) return '';
      const { data, error } = await auth.getSession();
      if (error || permitido?.uid !== uid || data?.session?.user?.id !== uid) return '';
      return data.session.access_token || '';
    }

    auth.onAuthStateChange((evento, sessao) => {
      if (evento === 'SIGNED_OUT') {
        exigirLogin = true;
        voltarLegado = false;
        invalidar();
        mostrarLogin();
      } else if (evento !== 'INITIAL_SESSION') {
        if (permitido && permitido.uid !== (sessao?.user?.id || null)) invalidar();
        // O callback do Auth precisa retornar antes de consultar o Supabase.
        setTimeout(() => { if (!ocupado) void atualizar(); }, 0);
      }
    });

    return { atualizar, entrar, sair, token, pedirLogin, retomarLegado, definirSenha, configurar, confirmarCodigo,
      entrarGerente, sairGerente, excluirCliente, gravarEstadoComVendasComoGerente, tokenGerente, gerenteAtivo: () => !!clienteGerente,
      operadorId: () => permitido?.uid || null, perfil: () => permitido?.perfil || null, sessaoAtiva: () => !!permitido?.uid };
  }

  return { criar, lerPermissao };
});

