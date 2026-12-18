// Rental agreement between owner and renter. One source for the app (#/agreement/:id)
// and the public page (/agreement.html). Bump VERSION when the clauses change.
export const AGREEMENT_VERSION = '2026-12';

const TEXT = {
  en: {
    title: 'Rental agreement',
    intro: 'This agreement is between the owner and the renter named below. It is made through ShareShelf (shareshelf.ee), which connects the parties and processes payments. ShareShelf is not a party to the rental and does not own the item.',
    labels: { owner: 'Owner', renter: 'Renter', item: 'Item', period: 'Rental period', rent: 'Rent', fee: 'Service fee (paid by the renter)', deposit: 'Deposit (held on the card)', value: 'Item value', renterOk: 'Accepted by the renter', ownerOk: 'Accepted by the owner', id: 'Booking', version: 'Version', pending: 'not yet' },
    clauses: [
      ['The item', 'The owner rents the item described above to the renter for the agreed period. The owner confirms that they own the item, that it is safe and that it works as described in the listing.'],
      ['Price and payment', 'The renter pays the rent and the ShareShelf service fee by card in the app. The owner receives the full rent.'],
      ['Deposit', 'The deposit is held on the renter’s card and released after the return check. The owner may keep part or all of the deposit only to cover damage or missing parts, and must describe the damage in the return check.'],
      ['Handover', 'At pickup and at return both parties check the item in the app and take photos. These checks and photos are the record of the item’s condition.'],
      ['Use of the item', 'The renter uses the item with care and only for its normal purpose, does not lend or rent it to anyone else, and follows the owner’s instructions.'],
      ['Return', 'The renter returns the item on the last day of the rental, clean and complete, at the agreed place and time. A later return must be agreed in the chat.'],
      ['Damage, loss and theft', 'The renter is responsible for the item from pickup until return. If the item is damaged beyond normal wear, the renter pays the reasonable repair cost, and the deposit is used first. If the item is lost, stolen or not returned, the renter pays the item value stated above, minus any deposit already kept.'],
      ['Cancellation', 'Before pickup the renter can cancel at no cost and the card hold is released. If the item does not work or is clearly not as described, the renter does not have to accept it, and the rent and fee are refunded.'],
      ['Disputes', 'The parties first try to agree in the chat. If they cannot, they write to support@shareshelf.ee and ShareShelf helps to find a fair solution. Estonian law applies.'],
      ['Acceptance', 'The renter accepts this agreement by sending the booking request, and the owner by confirming the booking. The ShareShelf terms of use also apply.'],
    ],
    note: 'Pilot version, December 2026.',
  },
  et: {
    title: 'Rendileping',
    intro: 'See leping on sõlmitud allpool nimetatud omaniku ja rentija vahel. Leping sõlmitakse ShareShelfi (shareshelf.ee) kaudu, mis viib pooled kokku ja vahendab makseid. ShareShelf ei ole rendi pool ega asja omanik.',
    labels: { owner: 'Omanik', renter: 'Rentija', item: 'Asi', period: 'Rendiperiood', rent: 'Rent', fee: 'Teenustasu (maksab rentija)', deposit: 'Tagatis (broneeritud kaardil)', value: 'Asja väärtus', renterOk: 'Rentija nõustus', ownerOk: 'Omanik nõustus', id: 'Broneering', version: 'Versioon', pending: 'veel mitte' },
    clauses: [
      ['Asi', 'Omanik annab ülal kirjeldatud asja rentijale kokkulepitud perioodiks rendile. Omanik kinnitab, et asi kuulub talle, on ohutu ja töötab nii, nagu kuulutuses kirjeldatud.'],
      ['Hind ja makse', 'Rentija maksab rendi ja ShareShelfi teenustasu rakenduses kaardiga. Omanik saab kogu rendisumma.'],
      ['Tagatis', 'Tagatis broneeritakse rentija kaardil ja vabastatakse pärast tagastamise kontrolli. Omanik võib tagatise osaliselt või täielikult endale jätta ainult kahjustuste või puuduvate osade katteks ning peab kahjustuse tagastamise kontrollis kirjeldama.'],
      ['Üleandmine', 'Üleandmisel ja tagastamisel kontrollivad mõlemad pooled asja rakenduses ja teevad fotod. Need kontrollid ja fotod näitavad asja seisukorda.'],
      ['Asja kasutamine', 'Rentija kasutab asja hoolikalt ja ainult selle tavapärasel otstarbel, ei laena ega rendi seda kellelegi teisele ning järgib omaniku juhiseid.'],
      ['Tagastamine', 'Rentija tagastab asja rendi viimasel päeval puhta ja komplektsena kokkulepitud kohas ja ajal. Hilisem tagastamine tuleb kokku leppida vestluses.'],
      ['Kahjustus, kaotsiminek ja vargus', 'Rentija vastutab asja eest üleandmisest tagastamiseni. Kui asi saab kahjustada üle tavapärase kulumise, maksab rentija mõistlikud parandamise kulud ning esmalt kasutatakse tagatist. Kui asi läheb kaotsi, varastatakse või jääb tagastamata, maksab rentija ülal märgitud asja väärtuse, millest arvatakse maha juba kinni peetud tagatis.'],
      ['Tühistamine', 'Enne üleandmist saab rentija broneeringu tasuta tühistada ja kaardi broneering vabastatakse. Kui asi ei tööta või ei vasta selgelt kirjeldusele, ei pea rentija seda vastu võtma ning rent ja teenustasu makstakse tagasi.'],
      ['Vaidlused', 'Pooled püüavad esmalt vestluses kokku leppida. Kui see ei õnnestu, kirjutavad nad aadressile support@shareshelf.ee ja ShareShelf aitab leida õiglase lahenduse. Kohaldatakse Eesti õigust.'],
      ['Nõustumine', 'Rentija nõustub lepinguga broneerimissoovi saatmisel ja omanik broneeringu kinnitamisel. Kehtivad ka ShareShelfi kasutustingimused.'],
    ],
    note: 'Pilootversioon, detsember 2026.',
  },
  ru: {
    title: 'Договор аренды',
    intro: 'Этот договор заключается между владельцем и арендатором, указанными ниже, через ShareShelf (shareshelf.ee). ShareShelf соединяет стороны и проводит оплату, но не является стороной аренды и не владеет вещью.',
    labels: { owner: 'Владелец', renter: 'Арендатор', item: 'Вещь', period: 'Срок аренды', rent: 'Аренда', fee: 'Сервисный сбор (платит арендатор)', deposit: 'Залог (блокируется на карте)', value: 'Стоимость вещи', renterOk: 'Арендатор согласился', ownerOk: 'Владелец согласился', id: 'Бронь', version: 'Версия', pending: 'ещё нет' },
    clauses: [
      ['Вещь', 'Владелец сдаёт арендатору вещь, описанную выше, на согласованный срок. Владелец подтверждает, что вещь принадлежит ему, безопасна и работает так, как описано в объявлении.'],
      ['Цена и оплата', 'Арендатор оплачивает аренду и сервисный сбор ShareShelf картой в приложении. Владелец получает всю сумму аренды.'],
      ['Залог', 'Залог блокируется на карте арендатора и снимается после проверки при возврате. Владелец может удержать часть или весь залог только за повреждения или недостающие части и должен описать повреждение в проверке при возврате.'],
      ['Передача', 'При выдаче и возврате обе стороны проверяют вещь в приложении и делают фото. Эти проверки и фото фиксируют состояние вещи.'],
      ['Пользование', 'Арендатор пользуется вещью бережно и только по назначению, не передаёт и не сдаёт её другим и следует указаниям владельца.'],
      ['Возврат', 'Арендатор возвращает вещь в последний день аренды, чистой и комплектной, в согласованном месте и времени. Более поздний возврат нужно согласовать в чате.'],
      ['Повреждение, утрата и кража', 'Арендатор отвечает за вещь с момента выдачи до возврата. Если вещь повреждена сверх обычного износа, арендатор оплачивает разумную стоимость ремонта, в первую очередь из залога. Если вещь утеряна, украдена или не возвращена, арендатор платит указанную выше стоимость вещи за вычетом уже удержанного залога.'],
      ['Отмена', 'До выдачи арендатор может бесплатно отменить бронь, блокировка на карте снимается. Если вещь не работает или явно не соответствует описанию, арендатор может её не принимать, а аренда и сбор возвращаются.'],
      ['Споры', 'Стороны сначала пытаются договориться в чате. Если не получается, они пишут на support@shareshelf.ee, и ShareShelf помогает найти справедливое решение. Применяется право Эстонии.'],
      ['Согласие', 'Арендатор принимает договор, отправляя запрос на бронь, а владелец — подтверждая бронь. Также действуют условия использования ShareShelf.'],
    ],
    note: 'Пилотная версия, декабрь 2026.',
  },
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// d: null for the public template, or { owner, renter, item, period, rent, fee, deposit, value, renterOk, ownerOk, id, version }
export function agreementHtml(lang, d = null) {
  const x = TEXT[lang] || TEXT.en;
  const L = x.labels;
  const rows = d ? [
    [L.owner, d.owner], [L.renter, d.renter], [L.item, d.item], [L.period, d.period],
    [L.rent, d.rent], [L.fee, d.fee], [L.deposit, d.deposit], [L.value, d.value],
    [L.renterOk, d.renterOk || L.pending], [L.ownerOk, d.ownerOk || L.pending],
    [L.id, d.id], [L.version, d.version || AGREEMENT_VERSION],
  ] : [];
  return `
    <h1>${esc(x.title)}</h1>
    <p class="muted">${esc(x.intro)}</p>
    ${rows.length ? `<dl class="deal">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>` : ''}
    <ol class="clauses">${x.clauses.map(([h, p]) => `<li><b>${esc(h)}.</b> ${esc(p)}</li>`).join('')}</ol>
    <p class="muted small">${esc(x.note)}</p>`;
}
