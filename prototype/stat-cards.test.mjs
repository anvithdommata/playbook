// Stat cards render only supplied values; missing values collapse into one note (never zero or estimates), zero stays zero.
import assert from 'node:assert/strict';
import {teamStatCards,sparkline} from './dist/stat-cards.js';
const me={name:'Panthers',played:3,wins:2,losses:1,ties:0};
const other={name:'Packers',played:3,wins:1,losses:2,ties:0};
const full=teamStatCards({teams:[me,other],standings:[me,other],weeks:[{week:1,score:90.5},{week:2,score:null},{week:3,score:102.25},{week:4,score:110}],home:110,incomplete:1},4);
assert.match(full,/data-countup="110"/);
assert.match(full,/▲ 7\.75/);                       // delta vs previous scored week
assert.match(full,/2–1/);                           // record
assert.match(full,/data-countup="1"/);              // rank 1
assert.match(full,/class="op-spark"/);              // sparkline from finite weeks only
assert.doesNotMatch(full,/op-stat-label">Win probability/,'no win-probability card without a model');
assert.match(full,/Also not available: Win probability \(no win model connected\)/);
const empty=teamStatCards({teams:[{...me,played:0,wins:0,losses:0}],standings:[{}],weeks:[{week:1,score:null}],home:null,incomplete:7},1);
assert.equal((empty.match(/data-countup/g)||[]).length,0,'no numeric values invented');
assert.doesNotMatch(empty,/class="op-stat"/,'no empty tiles');
assert.match(empty,/Not available yet: Week 1 points \(no starter points supplied yet\), Record \(no completed games, 7 incomplete\), League rank \(needs a completed game\), Win probability/);
const zero=teamStatCards({teams:[me],standings:[me],weeks:[{week:1,score:0}],home:0},1);
assert.match(zero,/data-countup="0"/,'actual zero preserved');
assert.equal(sparkline([null,4]),'','one point is not a trend');
assert.ok(!teamStatCards(null,1));
assert.match(teamStatCards({teams:[{name:'<x>',played:0}],standings:[],weeks:[]},1),/Not available yet/);
console.log('PASS: stat cards show supplied points/record/rank/delta/sparkline, keep zero, collapse missing values into one note, never invent win probability.');
