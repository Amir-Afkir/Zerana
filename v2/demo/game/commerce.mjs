const messages = {
  unavailable: 'La boutique est momentanément indisponible. Réessaie dans un instant.',
  email: 'Vérifie ton adresse e-mail.',
  link: 'Ce lien a expiré ou a déjà été utilisé. Demande un nouveau lien de connexion.',
  login: 'Reconnecte-toi pour continuer.',
  key: 'Cette clé ne correspond pas à l’achat de ce compte.',
  order: 'L’état de ta commande a changé. Actualise ton accès.',
  rate: 'Trop de tentatives. Réessaie dans une heure.',
  recent: 'Pour confirmer la suppression, reconnecte-toi depuis un nouveau lien.',
  checkout_pending: 'Un paiement est en cours de confirmation. Réessaie dans un instant.',
};

async function request(action, data) {
  const response = await fetch(`/api/zerana?action=${action}`, {
    cache: 'no-store',
    ...(data && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }),
  });
  if (!response.headers.get('content-type')?.includes('application/json')) {
    if (action === 'status' && (response.ok || response.status === 404)) {
      return { sales: false, available: false, state: 'none' };
    }
    throw new Error('unavailable');
  }
  const state = await response.json();
  if (!response.ok) throw new Error(state.error);
  return state;
}

function element(tag, label, props) {
  return Object.assign(document.createElement(tag), { textContent: label, ...props });
}

export async function showShop(dialog, { activation, returnUrl, isCurrent }) {
  const actions = dialog.querySelector('#game-shop-actions');
  const feedback = dialog.querySelector('#game-shop-feedback');
  const params = new URLSearchParams(returnUrl?.slice(1));
  let login = params.get('connexion');
  let key = params.get('licence');
  const payment = params.get('paiement');
  let busy = false;

  function report(message = '') {
    if (isCurrent()) feedback.textContent = message;
  }

  async function run(action) {
    if (busy) return;
    busy = true;
    const controls = [...actions.querySelectorAll('button, input')];
    controls.forEach(control => { control.disabled = true; });
    report('Un instant…');
    try {
      await action();
    } catch (error) {
      report(messages[error.message] || messages.unavailable);
      if (error.message === 'link') {
        login = null;
        try { await refresh(); } catch { /* The same panel can be reopened. */ }
      }
    } finally {
      controls.forEach(control => { control.disabled = false; });
      busy = false;
    }
  }

  function button(label, action, secondary = false) {
    const item = element('button', label, { type: 'button', className: secondary ? 'game-secondary' : '' });
    item.addEventListener('click', () => void run(action));
    actions.append(item);
  }

  function field(label, command, props, action) {
    const form = element('form');
    const input = element('input', '', { id: 'game-shop-field', required: true, ...props });
    form.append(element('label', label, { htmlFor: input.id }), input,
      element('button', command, { type: 'submit' }));
    form.addEventListener('submit', event => {
      event.preventDefault();
      void run(() => action(input.value.trim()));
    });
    actions.append(form);
  }

  function emailForm(label, success) {
    field('Adresse e-mail', label, { type: 'email', autocomplete: 'email', maxLength: 254 }, async email => {
      await request('login', { email, ...(activation && { flow: 'activation' }) });
      report(success);
    });
  }

  function switchPanel(status) {
    button(activation ? 'Voir l’offre' : 'J’ai déjà une clé', async () => {
      activation = !activation;
      report();
      render(status);
      (actions.querySelector('input') ?? actions.querySelector('button'))?.focus();
    }, true);
  }

  function render(status) {
    actions.replaceChildren();
    dialog.querySelector('#game-shop-title').textContent =
      activation && status.state !== 'active' ? 'Activer le jeu complet' : 'Jeu complet';
    dialog.querySelector('#game-shop-offer').hidden = activation || ['active', 'paid'].includes(status.state);
    if (login) {
      button('Confirmer mon adresse', async () => {
        await request('confirm', { token: login });
        login = null;
        report('Adresse confirmée.');
        await refresh();
      });
      return;
    }
    if (!status.email) {
      if (activation && !status.accounts && !status.sales && !status.available) {
        actions.append(element('p', 'L’activation du jeu complet est indisponible pour le moment.'));
        switchPanel(status);
        return;
      }
      if (!activation && !status.sales) {
        actions.append(element('p', 'L’édition complète sera proposée ici à sa sortie. La démo est disponible dès maintenant.'));
        switchPanel(status);
        return;
      }
      actions.append(element('p', activation
        ? 'Connecte-toi avec l’adresse utilisée à l’achat pour activer ta clé.'
        : 'Ton adresse sert à recevoir ta clé et à retrouver ton jeu.'));
      if (key) actions.append(element('p', 'Connecte-toi avec l’adresse utilisée à l’achat, puis rouvre le lien de ta clé.'));
      emailForm('M’envoyer un lien de connexion', 'Consulte ta boîte mail pour ouvrir ton lien de connexion.');
      switchPanel(status);
      return;
    }

    actions.append(element('p', status.email));
    if (status.state === 'active' && status.available) {
      actions.append(element('a', 'Jouer au jeu complet', { href: '/edition-complete/' }));
    } else if (status.state === 'paid') {
      field('Clé reçue par e-mail', 'Activer ma clé',
        { value: key ?? '', maxLength: 43, autocomplete: 'off', spellcheck: false }, async value => {
          await request('activate', { key: value });
          key = null;
          report('Ton jeu complet est débloqué.');
          await refresh();
        });
      button('Renvoyer ma clé', async () => {
        await request('resend', {});
        report('Ta clé a été renvoyée à cette adresse.');
      }, true);
    } else if (status.state === 'revoked') {
      actions.append(element('p', 'Cette licence a été désactivée.'));
    } else if (status.state === 'active') {
      actions.append(element('p', 'Ta licence est active. Le jeu complet est momentanément indisponible.'));
    } else if (activation) {
      actions.append(element('p', status.state === 'pending'
        ? 'Ta clé sera disponible dès la confirmation du paiement.'
        : 'Aucune licence à activer pour cette adresse.'));
      if (status.sales && status.state === 'none') switchPanel(status);
    } else if (status.sales) {
      button(status.state === 'pending' ? 'Reprendre le paiement' : 'Acheter le jeu complet · 19,99 €', async () => {
        const result = await request('checkout', {});
        if (result.url && isCurrent()) location.assign(result.url);
        else report('Le paiement est en cours de confirmation. Actualise ton accès dans un instant.');
      });
    } else {
      actions.append(element('p', 'Les ventes sont momentanément fermées.'));
    }
    if (status.state === 'pending' || status.state === 'none') {
      button('Actualiser mon accès', async () => {
        report();
        await refresh();
      }, true);
    }
    button('Se déconnecter', async () => {
      await request('logout', {});
      report('Tu es déconnecté.');
      await refresh();
    }, true);
    button('Supprimer mon compte', async () => {
      report();
      actions.replaceChildren(element('p', 'La suppression est définitive. Ta clé et ton accès au jeu complet seront révoqués.'));
      if (status.recent) {
        button('Supprimer définitivement', async () => {
          await request('delete', { confirm: true });
          key = null;
          report('Ton compte et ta licence ont été supprimés.');
          await refresh();
        });
      } else {
        emailForm('Recevoir un lien de confirmation',
          'Ouvre le lien reçu, puis confirme la suppression depuis ton compte.');
        actions.querySelector('input').value = status.email;
      }
      button('Annuler', async () => { report(); render(status); }, true);
      actions.querySelector('button').focus();
    }, true);
  }

  async function refresh() {
    const status = await request('status');
    if (isCurrent()) render(status);
  }
  actions.replaceChildren();
  await refresh();
  report({
    termine: 'Merci pour ton achat. Ta clé est envoyée après confirmation du paiement.',
    annule: 'Paiement annulé. Tu peux reprendre quand tu veux.',
    acces: 'Connecte-toi et active ta licence pour ouvrir le jeu complet.',
  }[payment] ?? '');
}
