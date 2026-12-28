import { driveScope, validateGrant } from './google-drive-api.js';

export function pickDriveFile(token, { projectNumber, pickerKey }) {
  const picker = window.google.picker;
  const view = new picker.DocsView(picker.ViewId.DOCS).setMode(picker.DocsViewMode.LIST);
  view.setIncludeFolders(true).setSelectFolderEnabled(false);
  return new Promise(resolve => {
    const dialog = new picker.PickerBuilder().addView(view).setAppId(projectNumber)
      .setDeveloperKey(pickerKey).setOAuthToken(token).setOrigin(location.origin).setLocale('ko')
      .setTitle('Google Drive에서 문서 선택 (HWPX·Word·PowerPoint·Excel·PDF·Markdown·HTML)').setCallback(data => {
        if (data.action === picker.Action.CANCEL) { dialog.dispose(); resolve(null); }
        if (data.action === picker.Action.PICKED) {
          dialog.dispose();
          const doc = data.docs?.[0];
          resolve(doc ? { id: doc.id, resourceKey: doc.resourceKey || '' } : null);
        }
      }).build();
    dialog.setVisible(true);
  });
}

export function loadPicker() {
  return new Promise((resolve, reject) => window.gapi.load('picker', {
    callback: resolve, onerror: () => reject(Error('Google Picker를 불러오지 못했습니다.')),
    timeout: 15000, ontimeout: () => reject(Error('Google Picker 연결 시간이 초과되었습니다.')),
  }));
}

export function webGrant(clientId) {
  let token = '', expires = 0;
  return {
    clear() { token = ''; expires = 0; },
    get() {
      if (token && Date.now() + 60000 < expires) return Promise.resolve(token);
      return new Promise((resolve, reject) => {
        const client = window.google.accounts.oauth2.initTokenClient({
          client_id: clientId, scope: driveScope, include_granted_scopes: false,
          callback: response => {
            try {
              if (response.error || !response.access_token) throw Error('Google 연결을 완료하지 못했습니다.');
              validateGrant(response.scope);
              token = response.access_token;
              expires = Date.now() + Number(response.expires_in || 0) * 1000;
              resolve(token);
            } catch (err) { reject(err); }
          },
          error_callback: () => reject(Error('Google 로그인 창을 닫았거나 팝업이 차단되었습니다.')),
        });
        client.requestAccessToken({ prompt: token ? '' : 'select_account' });
      });
    },
  };
}
