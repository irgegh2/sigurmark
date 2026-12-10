class SigurMarkApi {
  async request(path, options) {
    const response = await fetch(path, options);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.message || `Ошибка запроса (${response.status}).`);
      error.status = response.status;
      throw error;
    }
    return data;
  }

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

  sendSave(request) {
    return this.post(request.url, request.data, 5000);
  }
}

const sigurmarkApi = new SigurMarkApi();
