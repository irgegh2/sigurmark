import { t } from './i18n.js';
/**
 * @typedef {{url: '/api/save_annotations' | '/api/project/changes', data: object}} SaveRequest
 * @typedef {{status: 'saved', revision: string, file: string}} SaveResult
 */

class SigurMarkApi {
  /**
   * @param {string} path
   * @param {RequestInit} [options]
   * @returns {Promise<any>}
   */
  async request(path, options) {
    const response = await fetch(path, options);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(t(data.message) || t('Ошибка запроса ({0}).', response.status));
      error.status = response.status;
      throw error;
    }
    return data;
  }

  /**
   * @param {string} path
   * @param {object} data
   * @param {number} [timeout] Milliseconds before aborting the request.
   */
  async post(path, data, timeout) {
    const controller = timeout ? new AbortController() : null;
    const timer = controller && setTimeout(() => controller.abort(), timeout);
    try {
      return await this.request(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
        signal: controller?.signal
      });
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * @param {SaveRequest} request
   * @returns {Promise<SaveResult>}
   */
  sendSave(request) {
    return this.post(request.url, request.data, 5000);
  }
}

const sigurmarkApi = new SigurMarkApi();

export { SigurMarkApi, sigurmarkApi };
