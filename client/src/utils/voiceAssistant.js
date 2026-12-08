/**
 * Integrated Voice Assistant (Spec 3.5)
 * Uses window.speechSynthesis for TTS and SpeechRecognition / webkitSpeechRecognition for commands.
 */

export function isTtsSupported() {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

export function isSttSupported() {
  if (typeof window === 'undefined') return false;
  return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
}

export function stopSpeaking() {
  if (!isTtsSupported()) return;
  window.speechSynthesis.cancel();
}

export function buildMedicalSpeechScript(profile, mode = 'public', { includeSensitive = false } = {}) {
  if (!profile) return 'No medical profile loaded.';
  const topContacts = (profile.emergency_contacts || []).slice(0, 2);
  const contactsText = topContacts.length
    ? topContacts
        .map((c, idx) => `${idx === 0 ? 'Primary' : 'Secondary'} emergency contact is ${c.name}, ${c.relationship}.`)
        .join(' ')
    : 'No emergency contacts listed.';

  if (!includeSensitive) {
    return [
      `Emergency Profile for ${profile.full_name}${profile.age ? `, age ${profile.age}` : ''}.`,
      `Blood group: ${profile.blood_group || 'Unknown'}.`,
      contactsText,
      'Detailed medical history is protected and requires Hospital ID access.'
    ]
      .filter(Boolean)
      .join(' ');
  }

  const allergiesText = profile.allergies?.length
    ? `Critical allergies: ${profile.allergies.join(', ')}.`
    : 'No known allergies listed.';

  if (mode === 'allergies') {
    return `${profile.full_name}. ${allergiesText}`;
  }

  const conditionsText = profile.chronic_conditions?.length
    ? `Chronic conditions: ${profile.chronic_conditions.join(', ')}.`
    : '';
  const medsText = profile.medications?.length
    ? `Current medications: ${profile.medications.join(', ')}.`
    : '';
  const notesText = profile.medical_notes ? `Emergency instructions: ${profile.medical_notes}.` : '';

  return [
    `Hospital Emergency Medical Record for ${profile.full_name}${profile.age ? `, age ${profile.age}` : ''}.`,
    `Blood group: ${profile.blood_group || 'Unknown'}.`,
    allergiesText,
    conditionsText,
    medsText,
    notesText,
    contactsText
  ]
    .filter(Boolean)
    .join(' ');
}

export function speakText(text, { onStart, onEnd, onError } = {}) {
  if (!isTtsSupported()) {
    onError?.('Speech synthesis is not supported in this browser.');
    return false;
  }
  try {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = 0.96;
    utterance.pitch = 1.0;
    utterance.lang = 'en-US';
    utterance.onstart = () => onStart?.();
    utterance.onend = () => onEnd?.();
    utterance.onerror = (e) => onError?.(e.error || 'Speech error');
    window.speechSynthesis.speak(utterance);
    return true;
  } catch (err) {
    onError?.(err.message);
    return false;
  }
}

export function parseVoiceCommand(transcript, contacts = []) {
  const clean = String(transcript || '').toLowerCase().trim();
  if (!clean) return { action: 'unknown', raw: transcript };

  if (clean.includes('stop') || clean.includes('quiet') || clean.includes('silence')) {
    return { action: 'stop', raw: transcript };
  }
  if (clean.includes('allerg')) {
    return { action: 'read_allergies', raw: transcript };
  }
  if (clean.includes('read') || clean.includes('medical') || clean.includes('detail') || clean.includes('info')) {
    return { action: 'read_details', raw: transcript };
  }
  if (clean.includes('sos') || clean.includes('alert') || clean.includes('emergency message')) {
    return { action: 'send_sos', raw: transcript };
  }
  if (clean.includes('call') || clean.includes('dial') || clean.includes('phone')) {
    // Match specific contact name if spoken ("Call Priya", "Call Dr. Mehta")
    const matchedContact = contacts.find((c) => {
      const nameParts = c.name.toLowerCase().split(/\s+/).filter((p) => p.length > 2);
      return clean.includes(c.name.toLowerCase()) || nameParts.some((part) => clean.includes(part));
    });
    return {
      action: 'call_contact',
      contact: matchedContact || contacts[0] || null,
      raw: transcript
    };
  }

  return { action: 'unknown', raw: transcript };
}

export function createVoiceCommandListener({ onTranscript, onCommand, onStateChange, onError, contacts }) {
  if (!isSttSupported()) {
    onError?.('Voice recognition is unavailable in this browser. Use the on-screen buttons.');
    return null;
  }

  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const recognition = new Recognition();
  recognition.lang = 'en-US';
  recognition.interimResults = false;
  recognition.continuous = false;
  recognition.maxAlternatives = 1;

  recognition.onstart = () => onStateChange?.('listening');
  recognition.onend = () => onStateChange?.('idle');
  recognition.onerror = (event) => {
    onStateChange?.('idle');
    onError?.(event.error === 'not-allowed' ? 'Microphone permission denied' : `Voice error: ${event.error}`);
  };
  recognition.onresult = (event) => {
    const transcript = event.results?.[0]?.[0]?.transcript || '';
    onTranscript?.(transcript);
    const parsed = parseVoiceCommand(transcript, contacts);
    onCommand?.(parsed);
  };

  return recognition;
}
