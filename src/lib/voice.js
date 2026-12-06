export const MAX_VOICE_SECONDS = 15;
export const MIN_RECORDING_MS = 600;

export const VOICE_PROMPTS = {
  en: {
    title: 'Voice to Bill',
    tapToSpeak: 'Tap mic & speak',
    listening: 'Listening... tap stop when done',
    processing: 'Understanding your instruction...',
    tooShort: 'Recording was too short. Please tap mic and speak clearly.',
    micDenied: 'Microphone permission denied. Enable mic access in browser settings or use manual entry.',
    unsupported: 'Voice recording requires HTTPS and a modern browser.',
    repeatDefault: 'I could not hear that clearly. Please repeat customer name, amount, and Udhar or Jama.',
    example: 'Example: "Ramesh 500 udhar" or "Suresh 400 jama"',
    confirmTitle: 'Confirm Transaction',
    giveUdhar: 'Give Udhar',
    receiveJama: 'Receive Jama',
    confirmBtn: 'Confirm Transaction',
    speakAgainBtn: 'Speak Again',
    manualFallback: 'Enter Manually',
    askAnotherBtn: 'Ask Another',
    balanceAnswer: (name, amt) => `${name} owes ${amt}.`,
    totalBalanceAnswer: (amt) => `Total shop outstanding is ${amt}.`,
    speechLocale: 'en-IN',
  },
  te: {
    title: 'వాయిస్ బిల్లు',
    tapToSpeak: 'మైక్ నొక్కి మాట్లాడండి',
    listening: 'వింటున్నాను... పూర్తయ్యాక ఆపండి',
    processing: 'మీ మాట అర్థం చేసుకుంటున్నాను...',
    tooShort: 'రికార్డింగ్ చాలా చిన్నదిగా ఉంది. దయచేసి మళ్ళీ స్పష్టంగా మాట్లాడండి.',
    micDenied: 'మైక్రోఫోన్ అనుమతి నిరాకరించబడింది. బ్రౌజర్ సెట్టింగ్స్‌లో మైక్ ఆన్ చేయండి.',
    unsupported: 'వాయిస్ రికార్డింగ్‌కు HTTPS మరియు ఆధునిక బ్రౌజర్ అవసరం.',
    repeatDefault: 'స్పష్టంగా వినిపించలేదు. కస్టమర్ పేరు, మొత్తం మరియు ఉధార్ లేదా జమా మళ్ళీ చెప్పండి.',
    example: 'ఉదాహరణ: "రమేష్ కి 500 ఉధార్" లేదా "సురేష్ 400 జమా"',
    confirmTitle: 'లావాదేవీని నిర్ధారించండి',
    giveUdhar: 'ఉధార్ ఇవ్వండి',
    receiveJama: 'జమా తీసుకోండి',
    confirmBtn: 'నిర్ధారించండి',
    speakAgainBtn: 'మళ్ళీ చెప్పండి',
    manualFallback: 'మాన్యువల్‌గా నమోదు చేయండి',
    askAnotherBtn: 'మరో ప్రశ్న అడగండి',
    balanceAnswer: (name, amt) => `${name} బాకీ ${amt}.`,
    totalBalanceAnswer: (amt) => `మొత్తం షాపు బాకీ ${amt}.`,
    speechLocale: 'te-IN',
  },
  hi: {
    title: 'आवाज़ से बिल',
    tapToSpeak: 'माइक दबाएं और बोलें',
    listening: 'सुन रहा हूँ... पूरा होने पर रोकें',
    processing: 'आपकी बात समझ रहा हूँ...',
    tooShort: 'रिकॉर्डिंग बहुत छोटी थी। कृपया फिर से साफ़ बोलें।',
    micDenied: 'माइक्रोफ़ोन की अनुमति नहीं मिली। ब्राउज़र सेटिंग्स में माइक चालू करें।',
    unsupported: 'वॉइस रिकॉर्डिंग के लिए HTTPS और आधुनिक ब्राउज़र आवश्यक है।',
    repeatDefault: 'साफ़ सुनाई नहीं दिया। कृपया ग्राहक का नाम, राशि और उधार या जमा दोबारा बोलें।',
    example: 'उदाहरण: "रमेश को 500 उधार" या "सुरेश से 400 जमा"',
    confirmTitle: 'लेन-देन की पुष्टि करें',
    giveUdhar: 'उधार दें',
    receiveJama: 'जमा लें',
    confirmBtn: 'पुष्टि करें',
    speakAgainBtn: 'दोबारा बोलें',
    manualFallback: 'मैन्युअल दर्ज करें',
    askAnotherBtn: 'दूसरा सवाल पूछें',
    balanceAnswer: (name, amt) => `${name} का बकाया ${amt} है।`,
    totalBalanceAnswer: (amt) => `कुल दुकान का बकाया ${amt} है।`,
    speechLocale: 'hi-IN',
  },
  ta: {
    title: 'குரல் பில்',
    tapToSpeak: 'மைக்கை அழுத்தி பேசுங்கள்',
    listening: 'கேட்கிறேன்... முடிந்ததும் நிறுத்தவும்',
    processing: 'உங்கள் பதிவை புரிந்துகொள்கிறேன்...',
    tooShort: 'பதிவு மிகக் குறுகியதாக உள்ளது. தயவுசெய்து மீண்டும் தெளிவாகப் பேசுங்கள்.',
    micDenied: 'மைக்ரோஃபோன் அனுமதி மறுக்கப்பட்டது. உலாவி அமைப்புகளில் மைக்கை இயக்கவும்.',
    unsupported: 'குரல் பதிவுக்கு HTTPS மற்றும் நவீன உலாவி தேவை.',
    repeatDefault: 'தெளிவாக கேட்கவில்லை. வாடிக்கையாளர் பெயர், தொகை மற்றும் கடன் அல்லது வரவு மீண்டும் சொல்லவும்.',
    example: 'உதாரணம்: "ரமேஷ் 500 கடன்" அல்லது "சுரேஷ் 400 வரவு"',
    confirmTitle: 'பரிவர்த்தனையை உறுதிப்படுத்தவும்',
    giveUdhar: 'கடன் கொடு',
    receiveJama: 'வரவு பெறு',
    confirmBtn: 'உறுதிப்படுத்து',
    speakAgainBtn: 'மீண்டும் பேசுங்கள்',
    manualFallback: 'கைமுறையாக உள்ளிடவும்',
    askAnotherBtn: 'மற்றொன்று கேளுங்கள்',
    balanceAnswer: (name, amt) => `${name} நிலுவை ${amt}.`,
    totalBalanceAnswer: (amt) => `மொத்த கடை நிலுவை ${amt}.`,
    speechLocale: 'ta-IN',
  },
};

export function getVoicePrompts(lang) {
  return VOICE_PROMPTS[lang] || VOICE_PROMPTS.en;
}

export function checkVoiceSupport() {
  if (typeof window === 'undefined') {
    return { supported: false, reason: 'unsupported' };
  }
  if (!window.isSecureContext) {
    return { supported: false, reason: 'unsupported' };
  }
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    return { supported: false, reason: 'unsupported' };
  }
  return { supported: true, reason: null };
}

export function pickSupportedAudioMimeType() {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
    'audio/aac',
  ];
  for (const mime of candidates) {
    if (typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return '';
}

export function matchCustomerCandidates(customers, spokenName) {
  if (!spokenName || !Array.isArray(customers) || customers.length === 0) {
    return { exact: null, candidates: [] };
  }
  const needle = spokenName.trim().toLowerCase();
  if (!needle) return { exact: null, candidates: [] };

  const exactMatches = customers.filter((c) => (c.name || '').trim().toLowerCase() === needle);
  if (exactMatches.length === 1) {
    return { exact: exactMatches[0], candidates: exactMatches };
  }

  const partialMatches = customers.filter((c) => {
    const hay = (c.name || '').trim().toLowerCase();
    return hay.includes(needle) || needle.includes(hay);
  });

  if (partialMatches.length === 1) {
    return { exact: partialMatches[0], candidates: partialMatches };
  }

  return { exact: null, candidates: partialMatches.slice(0, 5) };
}

export function speakVoicePrompt(text, lang = 'en', onEnd = null) {
  if (typeof window === 'undefined' || !('speechSynthesis' in window) || !text) {
    onEnd?.();
    return;
  }
  try {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = getVoicePrompts(lang).speechLocale;
    utterance.rate = 0.98;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      onEnd?.();
    };
    utterance.onend = finish;
    utterance.onerror = finish;
    // Safety timeout in case mobile WebView never fires onend
    setTimeout(finish, 4500);
    window.speechSynthesis.speak(utterance);
  } catch {
    onEnd?.();
  }
}
