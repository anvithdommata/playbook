const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function decisionCard(card){
 if(!card)return '';
 const source=card.source||{};
 return `<section class="assistant-decision" aria-label="Fantasy decision"><small>PLAYBOOK / DECISION PREVIEW</small><h3>${esc(card.title)}</h3><p>${esc(card.summary)}</p><div class="decision-metrics">${(card.metrics||[]).map(m=>`<div><small>${esc(m.label)}</small><strong>${esc(m.value)}</strong></div>`).join('')}</div><ul>${(card.reasons||[]).map(r=>`<li>${esc(r)}</li>`).join('')}</ul><p class="decision-source">${esc(source.provider)} / ${esc(source.season)} Week ${esc(source.week)} / ${source.archived?'archived forecast':'forecast'}<br>Issued ${esc(source.issuedAt||'date unavailable')}${source.matchingLeagueWeek===false?'<br>Forecast does not match the selected league week.':''}</p>${card.followUp?`<span class="decision-followup">Next: ${esc(card.followUp)}</span>`:''}</section>`;
}
