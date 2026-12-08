import { FORMSPREE_CONFIG, resolveFormspreeEndpoint } from './config.js';

const FIELD_LIMITS = {
  nameMin: 2,
  nameMax: 100,
  emailMax: 160,
  phoneMax: 25,
  subjectMin: 2,
  subjectMax: 150,
  messageMin: 10,
  messageMax: 2000,
};

export function validateContactFields(values) {
  const errors = {};

  if (!values.name) {
    errors.name = 'Full name is required.';
  } else if (values.name.length < FIELD_LIMITS.nameMin) {
    errors.name = `Full name must be at least ${FIELD_LIMITS.nameMin} characters.`;
  } else if (values.name.length > FIELD_LIMITS.nameMax) {
    errors.name = `Full name must be ${FIELD_LIMITS.nameMax} characters or fewer.`;
  }

  if (!values.email) {
    errors.email = 'Email address is required.';
  } else if (values.email.length > FIELD_LIMITS.emailMax) {
    errors.email = `Email address must be ${FIELD_LIMITS.emailMax} characters or fewer.`;
  } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(values.email)) {
    errors.email = 'Please enter a valid email address.';
  }

  if (values.phone) {
    if (values.phone.length > FIELD_LIMITS.phoneMax) {
      errors.phone = `Phone number must be ${FIELD_LIMITS.phoneMax} characters or fewer.`;
    } else if (!/^[+\d\s().-]{6,25}$/.test(values.phone)) {
      errors.phone = 'Please enter a valid phone number or leave it blank.';
    }
  }

  if (!values.subject) {
    errors.subject = 'Subject is required.';
  } else if (values.subject.length < FIELD_LIMITS.subjectMin) {
    errors.subject = `Subject must be at least ${FIELD_LIMITS.subjectMin} characters.`;
  } else if (values.subject.length > FIELD_LIMITS.subjectMax) {
    errors.subject = `Subject must be ${FIELD_LIMITS.subjectMax} characters or fewer.`;
  }

  if (!values.message) {
    errors.message = 'Message is required.';
  } else if (values.message.length < FIELD_LIMITS.messageMin) {
    errors.message = `Message must be at least ${FIELD_LIMITS.messageMin} characters.`;
  } else if (values.message.length > FIELD_LIMITS.messageMax) {
    errors.message = `Message must be ${FIELD_LIMITS.messageMax} characters or fewer.`;
  }

  return errors;
}

export function initContactForm(settings = {}, options = {}) {
  const form = document.getElementById('contact-form');
  const disabledNotice = document.getElementById('contact-disabled-notice');
  const feedback = document.getElementById('contact-feedback');
  const submitBtn = document.getElementById('contact-submit-btn');
  const messageInput = document.getElementById('contact-message');
  const charCount = document.getElementById('contact-message-count');

  if (!form || !feedback || !submitBtn) return;

  const contactSettings = settings?.contact || {};
  const isEnabled = contactSettings.enabled !== false;

  if (!isEnabled) {
    form.hidden = true;
    if (disabledNotice) disabledNotice.hidden = false;
    return;
  }

  form.hidden = false;
  if (disabledNotice) disabledNotice.hidden = true;

  const successText = contactSettings.successMessage?.trim() || FORMSPREE_CONFIG.defaultSuccessMessage;
  const errorText = contactSettings.errorMessage?.trim() || FORMSPREE_CONFIG.defaultErrorMessage;

  let isSubmitting = false;

  const fieldMap = {
    name: document.getElementById('contact-name'),
    email: document.getElementById('contact-email'),
    phone: document.getElementById('contact-phone'),
    subject: document.getElementById('contact-subject'),
    message: messageInput,
  };

  const errorMap = {
    name: document.getElementById('error-contact-name'),
    email: document.getElementById('error-contact-email'),
    phone: document.getElementById('error-contact-phone'),
    subject: document.getElementById('error-contact-subject'),
    message: document.getElementById('error-contact-message'),
  };

  const updateCharCount = () => {
    if (!messageInput || !charCount) return;
    charCount.textContent = `${messageInput.value.length} / ${FIELD_LIMITS.messageMax}`;
  };

  const clearFieldError = (key) => {
    const input = fieldMap[key];
    const errEl = errorMap[key];
    if (input) input.removeAttribute('aria-invalid');
    if (errEl) {
      errEl.textContent = '';
      errEl.hidden = true;
    }
  };

  const showFieldErrors = (errors) => {
    let firstInvalid = null;
    for (const key of Object.keys(fieldMap)) {
      const msg = errors[key];
      const input = fieldMap[key];
      const errEl = errorMap[key];
      if (msg) {
        if (input) {
          input.setAttribute('aria-invalid', 'true');
          if (!firstInvalid) firstInvalid = input;
        }
        if (errEl) {
          errEl.textContent = msg;
          errEl.hidden = false;
        }
      } else {
        clearFieldError(key);
      }
    }
    firstInvalid?.focus();
  };

  const showBanner = (message, isError = false) => {
    feedback.hidden = false;
    feedback.textContent = message;
    feedback.className = `form-feedback ${isError ? 'is-error' : 'is-success'}`;
  };

  const hideBanner = () => {
    feedback.hidden = true;
    feedback.textContent = '';
  };

  const setLoadingState = (loading) => {
    isSubmitting = loading;
    submitBtn.disabled = loading;
    submitBtn.setAttribute('aria-busy', String(loading));
    submitBtn.textContent = loading ? 'Sending Message...' : 'Send Message';
  };

  Object.keys(fieldMap).forEach((key) => {
    fieldMap[key]?.addEventListener('input', () => {
      clearFieldError(key);
      if (key === 'message') updateCharCount();
    });
  });
  updateCharCount();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isSubmitting) return;

    hideBanner();

    const values = {
      name: fieldMap.name?.value.trim() || '',
      email: fieldMap.email?.value.trim() || '',
      phone: fieldMap.phone?.value.trim() || '',
      subject: fieldMap.subject?.value.trim() || '',
      message: fieldMap.message?.value.trim() || '',
      gotcha: document.getElementById('contact-gotcha')?.value || '',
    };

    const validationErrors = validateContactFields(values);
    if (Object.keys(validationErrors).length > 0) {
      showFieldErrors(validationErrors);
      showBanner('Please fix the highlighted fields before sending.', true);
      return;
    }

    showFieldErrors({});

    const endpoint = resolveFormspreeEndpoint(contactSettings);
    if (!endpoint) {
      showBanner('Contact form endpoint is not configured yet. Please configure your Formspree endpoint or contact me directly by email.', true);
      return;
    }

    const fetchFn = options.fetchImpl || window.fetch.bind(window);
    const payload = new FormData();
    payload.append('name', values.name);
    payload.append('email', values.email);
    if (values.phone) payload.append('phone', values.phone);
    payload.append('subject', values.subject);
    payload.append('_subject', `[Portfolio] ${values.subject}`);
    payload.append('message', values.message);
    payload.append('_gotcha', values.gotcha);

    setLoadingState(true);
    try {
      const response = await fetchFn(endpoint, {
        method: 'POST',
        body: payload,
        headers: {
          Accept: 'application/json',
        },
      });

      if (!response.ok) {
        let serverDetail = '';
        try {
          const data = await response.json();
          if (Array.isArray(data?.errors) && data.errors.length > 0) {
            serverDetail = data.errors.map((err) => err.message).filter(Boolean).join(' ');
          }
        } catch {
          // Ignore non-JSON error body
        }
        showBanner(serverDetail ? `${errorText} (${serverDetail})` : errorText, true);
        return;
      }

      form.reset();
      updateCharCount();
      showBanner(successText, false);
    } catch {
      showBanner(errorText, true);
    } finally {
      setLoadingState(false);
    }
  });
}
