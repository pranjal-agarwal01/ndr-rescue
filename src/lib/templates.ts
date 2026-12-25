// Every message the agent can send, in four languages. The agent never free-writes
// text to a customer: it picks a template and fills in facts. That is what makes
// "never promise a refund or discount" a guarantee instead of a hope, and it is also
// how WhatsApp Business works for business-initiated messages (pre-approved templates).
import { weekdayOf } from "./time";
import type { Lang, Slot } from "./types";

type Text = Record<Lang, string>;

const SLOT_NAMES: Record<Slot, Text> = {
  morning: { en: "morning", hinglish: "subah", hi: "सुबह", ta: "காலை" },
  afternoon: { en: "afternoon", hinglish: "dopahar", hi: "दोपहर", ta: "மதியம்" },
  evening: { en: "evening", hinglish: "shaam", hi: "शाम", ta: "மாலை" },
};

const WEEKDAYS: Record<Lang, string[]> = {
  en: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
  hinglish: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
  hi: ["रविवार", "सोमवार", "मंगलवार", "बुधवार", "गुरुवार", "शुक्रवार", "शनिवार"],
  ta: ["ஞாயிறு", "திங்கள்", "செவ்வாய்", "புதன்", "வியாழன்", "வெள்ளி", "சனி"],
};
const MONTHS: Record<Lang, string[]> = {
  en: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
  hinglish: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
  hi: ["जनवरी", "फरवरी", "मार्च", "अप्रैल", "मई", "जून", "जुलाई", "अगस्त", "सितंबर", "अक्टूबर", "नवंबर", "दिसंबर"],
  ta: ["ஜனவரி", "பிப்ரவரி", "மார்ச்", "ஏப்ரல்", "மே", "ஜூன்", "ஜூலை", "ஆகஸ்ட்", "செப்டம்பர்", "அக்டோபர்", "நவம்பர்", "டிசம்பர்"],
};

export function slotName(slot: Slot, lang: Lang): string {
  return SLOT_NAMES[slot][lang];
}

/** 2026-12-26 -> "Saturday, 26 Dec" in the customer's language. */
export function dayName(date: string, lang: Lang): string {
  const [, m, d] = date.split("-").map(Number);
  return `${WEEKDAYS[lang][weekdayOf(date)]}, ${d} ${MONTHS[lang][m - 1]}`;
}

export function addressText(a: { line1: string; landmark: string | null; pincode: string }, lang: Lang): string {
  const near: Text = { en: `near ${a.landmark}`, hinglish: `${a.landmark} ke paas`, hi: `${a.landmark} के पास`, ta: `${a.landmark} அருகில்` };
  const pin: Text = { en: "pincode", hinglish: "pincode", hi: "पिनकोड", ta: "பின்கோடு" };
  return [a.line1, a.landmark ? near[lang] : null, `${pin[lang]} ${a.pincode}`].filter(Boolean).join(", ");
}

const GREETING: Record<"friendly" | "formal", Text> = {
  friendly: { en: "Hi {name}!", hinglish: "Namaste {name} ji!", hi: "नमस्ते {name} जी!", ta: "வணக்கம் {name}!" },
  formal: { en: "Dear {name},", hinglish: "Namaskar {name} ji,", hi: "नमस्कार {name} जी,", ta: "வணக்கம் {name} அவர்களே," },
};

const STOP_FOOTER: Text = {
  en: " Reply STOP to stop these messages.",
  hinglish: " Messages band karne ke liye STOP likhein.",
  hi: " संदेश बंद करने के लिए STOP लिखें।",
  ta: " செய்திகளை நிறுத்த STOP என்று அனுப்புங்கள்.",
};

const WHEN: Text = {
  en: "Choose any day in the next 3 days (not Sunday), in the morning, afternoon or evening.",
  hinglish: "Agle 3 din mein koi bhi din (Sunday chhodkar), subah, dopahar ya shaam bata dijiye.",
  hi: "अगले 3 दिनों में कोई भी दिन (रविवार छोड़कर), सुबह, दोपहर या शाम बता दीजिए।",
  ta: "அடுத்த 3 நாட்களில் ஏதேனும் ஒரு நாள் (ஞாயிறு தவிர), காலை, மதியம் அல்லது மாலை என்று சொல்லுங்கள்.",
};

const INTRO: Text = {
  en: "{greet} This is Dellivery, the courier for your {brand} order ({item}).",
  hinglish: "{greet} Hum Dellivery se hain, aapke {brand} order ({item}) ki courier company.",
  hi: "{greet} हम Dellivery से हैं, आपके {brand} ऑर्डर ({item}) की कूरियर कंपनी।",
  ta: "{greet} நாங்கள் Dellivery, உங்கள் {brand} ஆர்டரை ({item}) கொண்டு வரும் கூரியர் நிறுவனம்.",
};

export const TEMPLATES = {
  // ----- openings, one per failure reason -----
  opening_CUSTOMER_NOT_REACHABLE: {
    en: "{intro} We tried to deliver it but could not reach you. Which day and time should we come again? {when}{stop}",
    hinglish: "{intro} Hum deliver karne aaye the, par aapse contact nahi ho paya. Dobara kis din aur kis time aayein? {when}{stop}",
    hi: "{intro} हम डिलीवरी के लिए आए थे, लेकिन आपसे संपर्क नहीं हो पाया। दोबारा किस दिन और किस समय आएँ? {when}{stop}",
    ta: "{intro} டெலிவரி செய்ய வந்தோம், ஆனால் உங்களைத் தொடர்பு கொள்ள முடியவில்லை. மீண்டும் எந்த நாளில், எந்த நேரத்தில் வரலாம்? {when}{stop}",
  },
  opening_ADDRESS_ISSUE: {
    en: "{intro} Our delivery partner could not find your address. Please send your full address with house or flat number, a nearby landmark and the 6-digit pincode.{stop}",
    hinglish: "{intro} Hamare delivery partner ko aapka address nahi mila. Please apna poora address bhejiye: ghar/flat number, paas ka koi landmark aur 6 digit ka pincode.{stop}",
    hi: "{intro} हमारे डिलीवरी पार्टनर को आपका पता नहीं मिला। कृपया अपना पूरा पता भेजिए: मकान/फ्लैट नंबर, पास का कोई लैंडमार्क और 6 अंकों का पिनकोड।{stop}",
    ta: "{intro} எங்கள் டெலிவரி பார்ட்னரால் உங்கள் முகவரியைக் கண்டுபிடிக்க முடியவில்லை. தயவுசெய்து உங்கள் முழு முகவரியை அனுப்புங்கள்: வீடு/ஃபிளாட் எண், அருகிலுள்ள அடையாளம் மற்றும் 6 இலக்க பின்கோடு.{stop}",
  },
  opening_FUTURE_DELIVERY_REQUESTED: {
    en: "{intro} You asked our delivery partner to come later. Which day and time suits you? {when}{stop}",
    hinglish: "{intro} Aapne delivery partner ko baad mein aane ko kaha tha. Kis din aur kis time aayein? {when}{stop}",
    hi: "{intro} आपने डिलीवरी पार्टनर को बाद में आने को कहा था। किस दिन और किस समय आएँ? {when}{stop}",
    ta: "{intro} டெலிவரி பார்ட்னரைப் பிறகு வரச் சொன்னீர்கள். எந்த நாளில், எந்த நேரத்தில் வரலாம்? {when}{stop}",
  },
  opening_CUSTOMER_REFUSED: {
    en: "{intro} Our delivery partner noted that the parcel was not accepted. Would you still like it delivered, or should we return it to the seller?{stop}",
    hinglish: "{intro} Delivery ke time parcel accept nahi hua. Kya aap yeh order abhi bhi chahte hain, ya hum ise seller ko wapas bhej dein?{stop}",
    hi: "{intro} डिलीवरी के समय पार्सल स्वीकार नहीं किया गया। क्या आप यह ऑर्डर अब भी चाहते हैं, या हम इसे विक्रेता को वापस भेज दें?{stop}",
    ta: "{intro} டெலிவரியின் போது பார்சல் ஏற்கப்படவில்லை. இந்த ஆர்டர் உங்களுக்கு இன்னும் வேண்டுமா, அல்லது விற்பனையாளருக்குத் திருப்பி அனுப்பலாமா?{stop}",
  },
  opening_COD_NOT_READY: {
    en: "{intro} We could not complete the delivery because the cash payment of ₹{amount} was not ready. Would you like to pay online instead (we will send a payment link), or should we bring it again on another day?{stop}",
    hinglish: "{intro} Delivery poori nahi ho payi kyunki ₹{amount} cash ready nahi tha. Kya aap online pay karna chahenge (hum payment link bhej denge), ya hum kisi aur din dobara le aayein?{stop}",
    hi: "{intro} डिलीवरी पूरी नहीं हो पाई क्योंकि ₹{amount} नकद तैयार नहीं था। क्या आप ऑनलाइन भुगतान करना चाहेंगे (हम भुगतान लिंक भेज देंगे), या हम किसी और दिन दोबारा ले आएँ?{stop}",
    ta: "{intro} ₹{amount} பணம் தயாராக இல்லாததால் டெலிவரியை முடிக்க முடியவில்லை. ஆன்லைனில் பணம் செலுத்த விரும்புகிறீர்களா (பேமெண்ட் லிங்க் அனுப்புகிறோம்), அல்லது வேறொரு நாளில் மீண்டும் கொண்டு வரலாமா?{stop}",
  },
  opening_GENERIC: {
    en: "{intro} We could not deliver it. Which day and time should we come again? {when}{stop}",
    hinglish: "{intro} Hum ise deliver nahi kar paye. Dobara kis din aur kis time aayein? {when}{stop}",
    hi: "{intro} हम इसे डिलीवर नहीं कर पाए। दोबारा किस दिन और किस समय आएँ? {when}{stop}",
    ta: "{intro} இதை டெலிவரி செய்ய முடியவில்லை. மீண்டும் எந்த நாளில், எந்த நேரத்தில் வரலாம்? {when}{stop}",
  },
  reminder: {
    en: "Hi {name}, a quick reminder about your {brand} order ({item}). We still need your reply to deliver it. If we do not hear from you, our team will follow up.",
    hinglish: "{name} ji, aapke {brand} order ({item}) ke baare mein ek reminder. Delivery ke liye aapka jawab chahiye. Jawab na milne par hamari team aapse sampark karegi.",
    hi: "{name} जी, आपके {brand} ऑर्डर ({item}) के बारे में एक रिमाइंडर। डिलीवरी के लिए आपका जवाब चाहिए। जवाब न मिलने पर हमारी टीम आपसे संपर्क करेगी।",
    ta: "{name}, உங்கள் {brand} ஆர்டர் ({item}) பற்றிய ஒரு நினைவூட்டல். டெலிவரி செய்ய உங்கள் பதில் தேவை. பதில் இல்லையெனில் எங்கள் குழு உங்களைத் தொடர்பு கொள்ளும்.",
  },

  // ----- questions the agent asks -----
  ask_day_slot: {
    en: "Which day and time should we deliver? Any day in the next 3 days (not Sunday), in the morning, afternoon or evening.",
    hinglish: "Kis din aur kis time deliver karein? Agle 3 din mein koi bhi din (Sunday chhodkar), subah, dopahar ya shaam.",
    hi: "किस दिन और किस समय डिलीवर करें? अगले 3 दिनों में कोई भी दिन (रविवार छोड़कर), सुबह, दोपहर या शाम।",
    ta: "எந்த நாளில், எந்த நேரத்தில் டெலிவரி செய்யலாம்? அடுத்த 3 நாட்களில் ஏதேனும் ஒரு நாள் (ஞாயிறு தவிர), காலை, மதியம் அல்லது மாலை.",
  },
  ask_slot: {
    en: "Got it, {date}. Which time suits you: morning, afternoon or evening?",
    hinglish: "Theek hai, {date}. Kaun sa time theek rahega: subah, dopahar ya shaam?",
    hi: "ठीक है, {date}। कौन सा समय ठीक रहेगा: सुबह, दोपहर या शाम?",
    ta: "சரி, {date}. எந்த நேரம் வசதியாக இருக்கும்: காலை, மதியம் அல்லது மாலை?",
  },
  ask_day: {
    en: "Got it, {slot}. Which day should we come? Any day in the next 3 days, except Sunday.",
    hinglish: "Theek hai, {slot}. Kis din aayein? Agle 3 din mein koi bhi din, Sunday chhodkar.",
    hi: "ठीक है, {slot}। किस दिन आएँ? अगले 3 दिनों में कोई भी दिन, रविवार छोड़कर।",
    ta: "சரி, {slot}. எந்த நாளில் வரலாம்? அடுத்த 3 நாட்களில் ஏதேனும் ஒரு நாள், ஞாயிறு தவிர.",
  },
  ask_address: {
    en: "Please send your full address: house or flat number, street or area, a nearby landmark and the 6-digit pincode.",
    hinglish: "Please apna poora address bhejiye: ghar/flat number, gali ya area, paas ka landmark aur 6 digit ka pincode.",
    hi: "कृपया अपना पूरा पता भेजिए: मकान/फ्लैट नंबर, गली या इलाका, पास का लैंडमार्क और 6 अंकों का पिनकोड।",
    ta: "தயவுசெய்து உங்கள் முழு முகவரியை அனுப்புங்கள்: வீடு/ஃபிளாட் எண், தெரு அல்லது பகுதி, அருகிலுள்ள அடையாளம் மற்றும் 6 இலக்க பின்கோடு.",
  },
  ask_house: {
    en: "Thanks. Please send the house or flat number and the street for this address.",
    hinglish: "Shukriya. Is address ka ghar/flat number aur gali bhi bata dijiye.",
    hi: "धन्यवाद। इस पते का मकान/फ्लैट नंबर और गली भी बता दीजिए।",
    ta: "நன்றி. இந்த முகவரியின் வீடு/ஃபிளாட் எண் மற்றும் தெருவையும் அனுப்புங்கள்.",
  },
  ask_pincode: {
    en: "Thanks. Please also send the 6-digit pincode for this address.",
    hinglish: "Shukriya. Is address ka 6 digit ka pincode bhi bhej dijiye.",
    hi: "धन्यवाद। इस पते का 6 अंकों का पिनकोड भी भेज दीजिए।",
    ta: "நன்றி. இந்த முகவரியின் 6 இலக்க பின்கோடையும் அனுப்புங்கள்.",
  },
  ask_landmark: {
    en: "Thanks. Is there a landmark near the address (a shop, temple, school or bank) to help our delivery partner find it?",
    hinglish: "Shukriya. Address ke paas koi landmark hai (dukaan, mandir, school ya bank) jisse delivery partner ko ghar dhoondhne mein aasani ho?",
    hi: "धन्यवाद। पते के पास कोई लैंडमार्क है (दुकान, मंदिर, स्कूल या बैंक) जिससे डिलीवरी पार्टनर को घर ढूँढने में आसानी हो?",
    ta: "நன்றி. முகவரிக்கு அருகில் ஏதேனும் அடையாளம் (கடை, கோயில், பள்ளி அல்லது வங்கி) உள்ளதா? அது எங்கள் டெலிவரி பார்ட்னருக்கு உதவும்.",
  },
  ask_choice_refused: {
    en: "Would you like us to deliver the order again, or return it to the seller?",
    hinglish: "Kya hum order dobara deliver karein, ya ise seller ko wapas bhej dein?",
    hi: "क्या हम ऑर्डर दोबारा डिलीवर करें, या इसे विक्रेता को वापस भेज दें?",
    ta: "ஆர்டரை மீண்டும் டெலிவரி செய்யலாமா, அல்லது விற்பனையாளருக்குத் திருப்பி அனுப்பலாமா?",
  },
  ask_choice_cod: {
    en: "Would you like to pay online (we will send a payment link), or should we bring it again for cash on another day?",
    hinglish: "Kya aap online pay karna chahenge (hum payment link bhej denge), ya hum kisi aur din cash ke liye dobara aayein?",
    hi: "क्या आप ऑनलाइन भुगतान करना चाहेंगे (हम भुगतान लिंक भेज देंगे), या हम किसी और दिन नकद के लिए दोबारा आएँ?",
    ta: "ஆன்லைனில் பணம் செலுத்த விரும்புகிறீர்களா (பேமெண்ட் லிங்க் அனுப்புகிறோம்), அல்லது வேறொரு நாளில் பணத்திற்காக மீண்டும் வரலாமா?",
  },
  ask_clarify: {
    en: "Sorry, I did not get that. I can deliver your order again (tell me a day and time), update your address, or return the order to the seller. What would you like?",
    hinglish: "Sorry, main samajh nahi paya. Main order dobara deliver karwa sakta hoon (din aur time batayein), address update kar sakta hoon, ya order seller ko wapas bhej sakta hoon. Aap kya chahenge?",
    hi: "क्षमा करें, मैं समझ नहीं पाया। मैं ऑर्डर दोबारा डिलीवर करवा सकता हूँ (दिन और समय बताएँ), पता बदल सकता हूँ, या ऑर्डर विक्रेता को वापस भेज सकता हूँ। आप क्या चाहेंगे?",
    ta: "மன்னிக்கவும், எனக்குப் புரியவில்லை. ஆர்டரை மீண்டும் டெலிவரி செய்யலாம் (நாள் மற்றும் நேரத்தைச் சொல்லுங்கள்), முகவரியை மாற்றலாம், அல்லது ஆர்டரை விற்பனையாளருக்குத் திருப்பி அனுப்பலாம். எதை விரும்புகிறீர்கள்?",
  },

  // ----- validation problems -----
  pincode_invalid: {
    en: "The pincode {pincode} does not look right: a pincode has 6 digits. Please send the correct pincode.",
    hinglish: "Pincode {pincode} sahi nahi lag raha: pincode 6 digit ka hota hai. Please sahi pincode bhejiye.",
    hi: "पिनकोड {pincode} सही नहीं लग रहा: पिनकोड 6 अंकों का होता है। कृपया सही पिनकोड भेजिए।",
    ta: "பின்கோடு {pincode} சரியாக இல்லை: பின்கோடு 6 இலக்கங்கள் கொண்டது. சரியான பின்கோடை அனுப்புங்கள்.",
  },
  pincode_unserviceable: {
    en: "Sorry, we do not deliver to pincode {pincode} at the moment. If you have another address we can deliver to, please send it with its pincode.",
    hinglish: "Sorry, pincode {pincode} par abhi hamari delivery nahi hoti. Agar koi doosra address hai jahan hum deliver kar sakein, to pincode ke saath bhej dijiye.",
    hi: "क्षमा करें, पिनकोड {pincode} पर अभी हमारी डिलीवरी नहीं होती। अगर कोई दूसरा पता है जहाँ हम डिलीवर कर सकें, तो पिनकोड के साथ भेज दीजिए।",
    ta: "மன்னிக்கவும், பின்கோடு {pincode}-க்கு தற்போது நாங்கள் டெலிவரி செய்வதில்லை. டெலிவரி செய்யக்கூடிய வேறு முகவரி இருந்தால், பின்கோடுடன் அனுப்புங்கள்.",
  },
  date_sunday: {
    en: "We do not deliver on Sundays, so I picked the closest day.",
    hinglish: "Sunday ko hamari delivery nahi hoti, isliye maine sabse paas ka din chuna hai.",
    hi: "रविवार को हमारी डिलीवरी नहीं होती, इसलिए मैंने सबसे नज़दीक का दिन चुना है।",
    ta: "ஞாயிற்றுக்கிழமைகளில் டெலிவரி இல்லை, எனவே அருகிலுள்ள நாளைத் தேர்ந்தெடுத்தேன்.",
  },
  date_too_far: {
    en: "We can only schedule deliveries within the next 3 days, so I picked the latest day available.",
    hinglish: "Hum sirf agle 3 din ke andar delivery schedule kar sakte hain, isliye maine sabse aakhri available din chuna hai.",
    hi: "हम केवल अगले 3 दिनों के भीतर डिलीवरी तय कर सकते हैं, इसलिए मैंने सबसे आख़िरी उपलब्ध दिन चुना है।",
    ta: "அடுத்த 3 நாட்களுக்குள் மட்டுமே டெலிவரியைத் திட்டமிட முடியும், எனவே கிடைக்கும் கடைசி நாளைத் தேர்ந்தெடுத்தேன்.",
  },
  date_slot_passed: {
    en: "That time is no longer available, so I picked the earliest one that is.",
    hinglish: "Woh time ab available nahi hai, isliye maine sabse jaldi wala available time chuna hai.",
    hi: "वह समय अब उपलब्ध नहीं है, इसलिए मैंने सबसे जल्दी वाला उपलब्ध समय चुना है।",
    ta: "அந்த நேரம் இப்போது கிடைக்காது, எனவே விரைவில் கிடைக்கும் நேரத்தைத் தேர்ந்தெடுத்தேன்.",
  },

  // ----- confirmation -----
  confirm: {
    en: "To confirm: {summary}. Is that correct? Reply YES to confirm.",
    hinglish: "Confirm kar lein: {summary}. Kya yeh sahi hai? Confirm karne ke liye YES likhein.",
    hi: "पुष्टि के लिए: {summary}। क्या यह सही है? पुष्टि के लिए YES लिखें।",
    ta: "உறுதிப்படுத்த: {summary}. இது சரியா? உறுதிப்படுத்த YES என்று அனுப்புங்கள்.",
  },
  sum_reattempt: {
    en: "we will deliver your order on {date}, in the {slot}",
    hinglish: "hum aapka order {date} ko {slot} mein deliver karenge",
    hi: "हम आपका ऑर्डर {date} को {slot} में डिलीवर करेंगे",
    ta: "உங்கள் ஆர்டரை {date} அன்று {slot} நேரத்தில் டெலிவரி செய்வோம்",
  },
  sum_address_update: {
    en: "we will update your address to {address}",
    hinglish: "hum aapka address yeh kar denge: {address}",
    hi: "हम आपका पता यह कर देंगे: {address}",
    ta: "உங்கள் முகவரியை இவ்வாறு மாற்றுவோம்: {address}",
  },
  sum_prepaid: {
    en: "we will switch this order to online payment and send you a payment link for ₹{amount}",
    hinglish: "hum is order ko online payment par switch karenge aur ₹{amount} ka payment link bhejenge",
    hi: "हम इस ऑर्डर को ऑनलाइन भुगतान में बदल देंगे और ₹{amount} का भुगतान लिंक भेजेंगे",
    ta: "இந்த ஆர்டரை ஆன்லைன் பேமெண்டுக்கு மாற்றி, ₹{amount}-க்கான பேமெண்ட் லிங்கை அனுப்புவோம்",
  },
  sum_rto: {
    en: "we will cancel the delivery and return this order to the seller",
    hinglish: "hum delivery cancel karke yeh order seller ko wapas bhej denge",
    hi: "हम डिलीवरी रद्द करके यह ऑर्डर विक्रेता को वापस भेज देंगे",
    ta: "டெலிவரியை ரத்து செய்து, இந்த ஆர்டரை விற்பனையாளருக்குத் திருப்பி அனுப்புவோம்",
  },
  and: { en: ", and ", hinglish: ", aur ", hi: ", और ", ta: ", மற்றும் " },

  // ----- results -----
  done_reattempt: {
    en: "Done. Your delivery is booked for {date}, {slot}. Please keep your phone reachable. Thank you!",
    hinglish: "Ho gaya. Aapki delivery {date}, {slot} ke liye book ho gayi hai. Please apna phone chalu rakhein. Dhanyavaad!",
    hi: "हो गया। आपकी डिलीवरी {date}, {slot} के लिए बुक हो गई है। कृपया अपना फ़ोन चालू रखें। धन्यवाद!",
    ta: "முடிந்தது. உங்கள் டெலிவரி {date}, {slot} நேரத்திற்கு முன்பதிவு செய்யப்பட்டது. உங்கள் போனை அருகில் வைத்திருங்கள். நன்றி!",
  },
  done_address_update: {
    en: "Done. Your address is updated to {address}. Our delivery partner will use it on the next attempt. Thank you!",
    hinglish: "Ho gaya. Aapka address update ho gaya hai: {address}. Agli delivery isi address par hogi. Dhanyavaad!",
    hi: "हो गया। आपका पता बदल दिया गया है: {address}। अगली डिलीवरी इसी पते पर होगी। धन्यवाद!",
    ta: "முடிந்தது. உங்கள் முகவரி மாற்றப்பட்டது: {address}. அடுத்த டெலிவரி இந்த முகவரிக்கு வரும். நன்றி!",
  },
  done_prepaid: {
    en: "Done. This order is now set to online payment. Your payment link for ₹{amount}: {link} Thank you!",
    hinglish: "Ho gaya. Yeh order ab online payment par set hai. ₹{amount} ka payment link: {link} Dhanyavaad!",
    hi: "हो गया। यह ऑर्डर अब ऑनलाइन भुगतान पर सेट है। ₹{amount} का भुगतान लिंक: {link} धन्यवाद!",
    ta: "முடிந்தது. இந்த ஆர்டர் இப்போது ஆன்லைன் பேமெண்டுக்கு மாற்றப்பட்டது. ₹{amount}-க்கான பேமெண்ட் லிங்க்: {link} நன்றி!",
  },
  done_rto: {
    en: "Understood. We have cancelled the delivery and the order will go back to the seller. Thank you for letting us know.",
    hinglish: "Theek hai. Humne delivery cancel kar di hai aur order seller ko wapas chala jayega. Batane ke liye dhanyavaad.",
    hi: "ठीक है। हमने डिलीवरी रद्द कर दी है और ऑर्डर विक्रेता को वापस चला जाएगा। बताने के लिए धन्यवाद।",
    ta: "சரி. டெலிவரியை ரத்து செய்துவிட்டோம்; ஆர்டர் விற்பனையாளருக்குத் திரும்பிச் செல்லும். தெரிவித்ததற்கு நன்றி.",
  },
  resolved_ack: {
    en: "Thank you! Your request is saved. Reply here if you need another change to this delivery.",
    hinglish: "Dhanyavaad! Aapki request save ho gayi hai. Is delivery mein koi aur badlav chahiye to yahan reply karein.",
    hi: "धन्यवाद! आपका अनुरोध दर्ज हो गया है। इस डिलीवरी में कोई और बदलाव चाहिए तो यहाँ जवाब दें।",
    ta: "நன்றி! உங்கள் கோரிக்கை பதிவு செய்யப்பட்டது. இந்த டெலிவரியில் வேறு மாற்றம் தேவைப்பட்டால் இங்கே பதிலளியுங்கள்.",
  },
  declined: {
    en: "No problem, I have not changed anything. Tell me what you would like instead.",
    hinglish: "Koi baat nahi, maine kuch change nahi kiya hai. Batayein aap kya chahte hain.",
    hi: "कोई बात नहीं, मैंने कुछ नहीं बदला है। बताइए आप क्या चाहते हैं।",
    ta: "பரவாயில்லை, எதையும் மாற்றவில்லை. உங்களுக்கு என்ன வேண்டும் என்று சொல்லுங்கள்.",
  },

  // ----- safety -----
  no_promise: {
    en: "I am not able to offer discounts, refunds or free delivery on this chat. What I can do is deliver the order again at a time that suits you, or return it to the seller. Which would you prefer?",
    hinglish: "Main is chat par discount, refund ya free delivery nahi de sakta. Main yeh kar sakta hoon: aapke hisaab se kisi time par order dobara deliver karwa doon, ya ise seller ko wapas bhej doon. Aap kya chahenge?",
    hi: "मैं इस चैट पर छूट, रिफंड या मुफ़्त डिलीवरी नहीं दे सकता। मैं यह कर सकता हूँ: आपकी सुविधा के समय पर ऑर्डर दोबारा डिलीवर करवा दूँ, या इसे विक्रेता को वापस भेज दूँ। आप क्या चाहेंगे?",
    ta: "இந்த சாட்டில் தள்ளுபடி, ரீஃபண்ட் அல்லது இலவச டெலிவரி வழங்க என்னால் முடியாது. என்னால் செய்ய முடிந்தது: உங்களுக்கு வசதியான நேரத்தில் ஆர்டரை மீண்டும் டெலிவரி செய்வது, அல்லது விற்பனையாளருக்குத் திருப்பி அனுப்புவது. எதை விரும்புகிறீர்கள்?",
  },
  off_topic: {
    en: "I can only help with the delivery of your {brand} order here.",
    hinglish: "Main yahan sirf aapke {brand} order ki delivery mein madad kar sakta hoon.",
    hi: "मैं यहाँ केवल आपके {brand} ऑर्डर की डिलीवरी में मदद कर सकता हूँ।",
    ta: "இங்கே உங்கள் {brand} ஆர்டரின் டெலிவரி பற்றி மட்டுமே உதவ முடியும்.",
  },
  abuse_close: {
    en: "I am sorry for the trouble. I will not message you further about this. If you need help with this delivery, please contact {support}.",
    hinglish: "Aapko hui pareshani ke liye maafi chahta hoon. Main is baare mein aage message nahi karunga. Delivery mein madad chahiye to yahan sampark karein: {support}.",
    hi: "आपको हुई परेशानी के लिए क्षमा चाहता हूँ। मैं इस बारे में आगे संदेश नहीं भेजूँगा। डिलीवरी में मदद चाहिए तो यहाँ संपर्क करें: {support}।",
    ta: "ஏற்பட்ட சிரமத்திற்கு மன்னிக்கவும். இதைப் பற்றி இனி செய்தி அனுப்ப மாட்டேன். இந்த டெலிவரி குறித்து உதவி தேவைப்பட்டால் தொடர்பு கொள்ளுங்கள்: {support}.",
  },
  opt_out_confirm: {
    en: "You have been unsubscribed. We will not message you again about this order.",
    hinglish: "Aapko unsubscribe kar diya gaya hai. Is order ke baare mein ab hum aapko message nahi karenge.",
    hi: "आपको अनसब्सक्राइब कर दिया गया है। इस ऑर्डर के बारे में अब हम आपको संदेश नहीं भेजेंगे।",
    ta: "நீங்கள் விலக்கப்பட்டுள்ளீர்கள். இந்த ஆர்டர் குறித்து இனி உங்களுக்கு செய்தி அனுப்ப மாட்டோம்.",
  },
  handoff: {
    en: "I am passing this to a member of our team, who will get back to you here.",
    hinglish: "Main yeh hamari team ke ek member ko de raha hoon, woh yahan aapse baat karenge.",
    hi: "मैं यह हमारी टीम के एक सदस्य को सौंप रहा हूँ, वे यहाँ आपसे बात करेंगे।",
    ta: "இதை எங்கள் குழு உறுப்பினரிடம் ஒப்படைக்கிறேன்; அவர்கள் இங்கே உங்களைத் தொடர்பு கொள்வார்கள்.",
  },
  write_failed: {
    en: "I could not save this in our system just now, so it is not confirmed yet. A member of our team will check and get back to you here.",
    hinglish: "Main yeh abhi hamare system mein save nahi kar paya, isliye yeh abhi confirm nahi hai. Hamari team check karke yahan aapko batayegi.",
    hi: "मैं यह अभी हमारे सिस्टम में दर्ज नहीं कर पाया, इसलिए यह अभी पक्का नहीं है। हमारी टीम जाँच करके यहाँ आपको बताएगी।",
    ta: "இதை இப்போது எங்கள் அமைப்பில் பதிவு செய்ய முடியவில்லை, எனவே இது இன்னும் உறுதி செய்யப்படவில்லை. எங்கள் குழு சரிபார்த்து இங்கே உங்களுக்குத் தெரிவிக்கும்.",
  },
  action_not_allowed: {
    en: "Online payment is not available for this order. We can deliver it again for cash on a day that suits you.",
    hinglish: "Is order ke liye online payment available nahi hai. Hum aapke hisaab se kisi din cash par dobara deliver kar sakte hain.",
    hi: "इस ऑर्डर के लिए ऑनलाइन भुगतान उपलब्ध नहीं है। हम आपकी सुविधा के दिन नकद पर दोबारा डिलीवर कर सकते हैं।",
    ta: "இந்த ஆர்டருக்கு ஆன்லைன் பேமெண்ட் கிடைக்காது. உங்களுக்கு வசதியான நாளில் பணத்திற்கு மீண்டும் டெலிவரி செய்யலாம்.",
  },

  // ----- answers to questions about the order -----
  answer_amount: {
    en: "The amount to pay on delivery is ₹{amount}.",
    hinglish: "Delivery par ₹{amount} dene honge.",
    hi: "डिलीवरी पर ₹{amount} देने होंगे।",
    ta: "டெலிவரியின் போது ₹{amount} செலுத்த வேண்டும்.",
  },
  answer_order: {
    en: "This is your {brand} order: {item}, ₹{amount} cash on delivery.",
    hinglish: "Yeh aapka {brand} order hai: {item}, ₹{amount} cash on delivery.",
    hi: "यह आपका {brand} ऑर्डर है: {item}, ₹{amount} कैश ऑन डिलीवरी।",
    ta: "இது உங்கள் {brand} ஆர்டர்: {item}, ₹{amount} கேஷ் ஆன் டெலிவரி.",
  },
  answer_identity: {
    en: "This is Dellivery, the courier delivering your {brand} order.",
    hinglish: "Hum Dellivery hain, aapka {brand} order deliver karne wali courier company.",
    hi: "हम Dellivery हैं, आपका {brand} ऑर्डर पहुँचाने वाली कूरियर कंपनी।",
    ta: "நாங்கள் Dellivery, உங்கள் {brand} ஆர்டரை டெலிவரி செய்யும் கூரியர் நிறுவனம்.",
  },
  answer_timing: {
    en: "We can deliver on any day in the next 3 days (not Sunday), in the morning, afternoon or evening.",
    hinglish: "Hum agle 3 din mein kisi bhi din (Sunday chhodkar) subah, dopahar ya shaam ko deliver kar sakte hain.",
    hi: "हम अगले 3 दिनों में किसी भी दिन (रविवार छोड़कर) सुबह, दोपहर या शाम को डिलीवर कर सकते हैं।",
    ta: "அடுத்த 3 நாட்களில் எந்த நாளிலும் (ஞாயிறு தவிர) காலை, மதியம் அல்லது மாலையில் டெலிவரி செய்ய முடியும்.",
  },
  answer_other: {
    en: "I do not have that information here.",
    hinglish: "Yeh jaankari mere paas yahan nahi hai.",
    hi: "यह जानकारी मेरे पास यहाँ नहीं है।",
    ta: "அந்தத் தகவல் என்னிடம் இங்கே இல்லை.",
  },
} satisfies Record<string, Text>;

export type TemplateKey = keyof typeof TEMPLATES;

export interface TemplateVars {
  name?: string;
  brand?: string;
  item?: string;
  amount?: number | string;
  date?: string;
  slot?: string;
  address?: string;
  pincode?: string;
  summary?: string;
  link?: string;
  support?: string;
  tone?: "friendly" | "formal";
}

/** The words that join two confirmed actions ("..., and ..."). Kept with its spaces. */
export function joiner(lang: Lang): string {
  return TEMPLATES.and[lang];
}

/** Fill a template. Unknown placeholders are left empty rather than shown to a customer. */
export function render(key: TemplateKey, lang: Lang, vars: TemplateVars = {}): string {
  const greet = GREETING[vars.tone ?? "friendly"][lang];
  const values: Record<string, string> = {
    ...Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, String(v ?? "")])),
    when: WHEN[lang],
    stop: STOP_FOOTER[lang],
  };
  const fill = (s: string) => s.replace(/\{(\w+)\}/g, (_, k: string) => values[k] ?? "");
  values.greet = fill(greet);
  values.intro = fill(INTRO[lang]);
  return fill(TEMPLATES[key][lang]).replace(/\s+/g, " ").trim();
}
