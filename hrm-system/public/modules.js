/* Giao diện các module: Tổng quan, Chấm công, Nghỉ phép, Lương, Cấu hình.
   Dùng các hàm chung của index.html: $, esc, api, modal, fail, mng, render, me, ROLES */
var fmt = function (n) { return Number(n || 0).toLocaleString('vi-VN'); };
var thisMonth = function () { var d = new Date(); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2); };
var DOW = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
var dmy = function (s) { return s ? s.slice(8) + '/' + s.slice(5, 7) : ''; };
var attM = thisMonth(), attEmp = null, attQ = '', attDept = '', attPage = 1, lvS = '', leaveQ = '', leaveMonth = '', leaveDept = '', leavePage = 1,
  otQ = '', otMonth = '', otDept = '', otPage = 1, empPage = 1, payTab = 'periods', payOpen = null, payMonth = '', slips = [];

var kioskStream = null, kioskReady = false, kioskCapturingFrames = false, kioskActionName = '', kioskSession = 0;
var kioskEnrollFrames = [];
var dashboardClockTimer = null;
function resetViews() { attEmp = null; payOpen = null; kioskStop(); }
function kpi(label, val, sub, icon) { var n=Number(val)||0;return '<div class="kpi"><div class="kpi-head"><span class="ki">' + ico(icon || 'doc') + '</span><span class="kpi-trend neutral">— Cập nhật</span></div><div class="v" data-count="'+n+'">' + fmt(n) + '</div><small>' + label + '</small>' + (sub ? '<small>' + sub + '</small>' : '') + '<svg class="kpi-spark" viewBox="0 0 96 24" aria-hidden="true"><polyline points="0,18 16,16 30,18 45,10 60,13 77,7 96,9"></polyline></svg></div>'; }
function animateDashboardCounters(){document.querySelectorAll('#v .kpi [data-count]').forEach(function(el){var target=Number(el.getAttribute('data-count'))||0,start=0,t0=performance.now();function step(now){var p=Math.min(1,(now-t0)/500),e=1-Math.pow(1-p,3);el.textContent=fmt(Math.round(start+(target-start)*e));if(p<1)requestAnimationFrame(step)}requestAnimationFrame(step)})}
function updateDashboardClock(){var el=$('dashboardClock');if(el)el.textContent=new Date().toLocaleTimeString('vi-VN',{hour:'2-digit',minute:'2-digit',second:'2-digit'})}
function startDashboardClock(){if(dashboardClockTimer)clearInterval(dashboardClockTimer);updateDashboardClock();dashboardClockTimer=setInterval(updateDashboardClock,1000)}
function attendanceHeatmap(days,month){var rows=days||[];if(!rows.length)return '<div class="empty-state heatmap-empty"><div class="empty-art">·</div><p>Chưa có dữ liệu chấm công</p><small>Hệ thống sẽ hiển thị lịch sau khi có ngày công.</small></div>';return '<div class="heatmap-head"><span>Thấp</span><i class="heatmap-legend low"></i><i class="heatmap-legend mid"></i><i class="heatmap-legend high"></i><span>Cao</span></div><div class="heatmap-grid" aria-label="Lịch chấm công tháng '+esc(month)+'">'+rows.map(function(day){var s=String(day.status||''),level=/Đi làm/.test(s)&&!/muộn/.test(s)?'high':/muộn|Thiếu/.test(s)?'mid':/Nghỉ phép/.test(s)?'leave':/Vắng/.test(s)?'bad':'low';return '<div class="heat-cell '+level+'" title="'+esc(day.date+' · '+(day.status||'Chưa ghi nhận'))+'"><span>'+esc(String(Number(day.date.slice(-2))))+'</span></div>'}).join('')+'</div><div class="heatmap-caption">'+esc(month)+' · Màu đậm hơn thể hiện ngày công tốt hơn</div>'}
function doughnutChart(data,total){
 var colors=['var(--ok)','var(--wa)','var(--pri)','var(--bd)'],sum=data.reduce(function(s,x){return s+Number(x.value||0)},0),denom=Math.max(Number(total)||0,sum),circ=301.59,gap=3,offset=0;
 var segments=data.map(function(item,i){var value=Number(item.value||0),arc=denom?value/denom*(circ-gap*data.length):0,html='<circle class="attendance-segment" cx="60" cy="60" r="48" stroke="'+colors[i]+'" stroke-dasharray="'+arc.toFixed(2)+' '+circ+'" stroke-dashoffset="-'+offset.toFixed(2)+'"></circle>';offset+=arc+gap;return html}).join('');
 var empty=sum===Number(data[data.length-1]&&data[data.length-1].value||0)&&sum>0;
 var legend=data.map(function(item,i){var value=Number(item.value||0),percent=denom?Math.round(value/denom*100):0;return '<div class="simple-legend-row"><i style="background:'+colors[i]+'"></i><span>'+esc(item.name)+'</span><b>'+fmt(value)+'</b><small>'+percent+'%</small></div>'}).join('');
 return '<div class="simple-attendance"><div class="simple-donut"><svg viewBox="0 0 120 120" role="img" aria-label="Tình hình chấm công hôm nay"><circle class="attendance-ring-track" cx="60" cy="60" r="48"></circle>'+segments+'</svg><div class="attendance-ring-center"><strong>'+fmt(total)+'</strong><span>nhân sự</span></div></div><div class="simple-attendance-info"><h3>'+ (empty?'Chưa có lượt check-in':'Hôm nay')+'</h3><p>'+(empty?'Nhân viên hãy check-in để cập nhật dữ liệu.':'Tổng quan trạng thái chấm công hiện tại.')+'</p><div class="simple-legend">'+legend+'</div></div></div>';
}
function legacyPayrollColumns(data){
 if(!data||!data.length)return '<div class="payroll-empty"><svg viewBox="0 0 120 80" aria-hidden="true"><rect x="18" y="42" width="16" height="20" rx="3"></rect><rect x="52" y="28" width="16" height="34" rx="3"></rect><rect x="86" y="50" width="16" height="12" rx="3"></rect><path d="M10 63h100"></path></svg><b>Chưa có dữ liệu quỹ lương</b><span>Chốt kỳ lương đầu tiên để xem biểu đồ</span></div>';
 var values=data.map(function(item){return Number(item.net)||0}),rawMin=Math.min.apply(null,values.concat([0])),rawMax=Math.max.apply(null,values.concat([0])),rawRange=Math.max(rawMax-rawMin,1),rough=rawRange/5,power=Math.pow(10,Math.floor(Math.log10(rough))),normalized=rough/power,niceFactor=normalized<=1?1:normalized<=2?2:normalized<=2.5?2.5:normalized<=5?5:10,stepValue=niceFactor*power,minValue=Math.floor(rawMin/stepValue)*stepValue,maxValue=Math.ceil(rawMax/stepValue)*stepValue,range=maxValue-minValue||1,ticks=[];
 for(var tick=minValue;tick<=maxValue+stepValue*.01;tick+=stepValue)ticks.push(tick);
 var h=300,top=24,bottom=264,plotHeight=bottom-top,w=Math.max(760,data.length*180),left=24,right=w-20,cell=(right-left)/data.length,zeroY=top+(maxValue/range)*plotHeight,barWidth=Math.max(44,Math.min(56,cell*.25));
 var grid=ticks.map(function(tick){var y=top+(maxValue-tick)/range*plotHeight,isZero=Math.abs(tick)<.001;return '<line class="pay-grid-line'+(isZero?' zero':'')+'" x1="0" y1="'+y.toFixed(2)+'" x2="'+w+'" y2="'+y.toFixed(2)+'"></line>'}).join('');
 var axis=ticks.reverse().map(function(tick){var label=Math.abs(tick)>=1000000?(tick/1000000).toLocaleString('vi-VN',{maximumFractionDigits:1})+' tr':fmt(tick);return '<span style="top:'+((maxValue-tick)/range*plotHeight+top)+'px">'+esc(label)+'</span>'}).join('');
 var points=[],marks=data.map(function(item,i){var value=Number(item.net)||0,x=left+cell*(i+.5),y=value>=0?zeroY-(value/range*plotHeight):zeroY,height=Math.abs(value)/range*plotHeight,month=String(item.month||''),label=month.length>=7?'Tháng '+month.slice(5,7):month,shortValue=(Math.abs(value)/1000000).toLocaleString('vi-VN',{maximumFractionDigits:1})+' tr',prev=i?values[i-1]:0,change=prev?((value-prev)/Math.abs(prev)*100):null,changeText=change===null?'Kỳ đầu tiên':(change>=0?'+':'')+Math.round(change)+'% so với kỳ trước';points.push({x:x,y:value>=0?y:zeroY-height,value:value});var path=value>=0?'M '+(x-barWidth/2)+' '+(y+8)+' Q '+(x-barWidth/2)+' '+y+' '+(x-barWidth/2+8)+' '+y+' L '+(x+barWidth/2-8)+' '+y+' Q '+(x+barWidth/2)+' '+y+' '+(x+barWidth/2)+' '+(y+8)+' L '+(x+barWidth/2)+' '+zeroY+' L '+(x-barWidth/2)+' '+zeroY+' Z':'M '+(x-barWidth/2)+' '+zeroY+' L '+(x+barWidth/2)+' '+zeroY+' L '+(x+barWidth/2)+' '+(zeroY+height-8)+' Q '+(x+barWidth/2)+' '+(zeroY+height)+' '+(x+barWidth/2-8)+' '+(zeroY+height)+' L '+(x-barWidth/2+8)+' '+(zeroY+height)+' Q '+(x-barWidth/2)+' '+(zeroY+height)+' '+(x-barWidth/2)+' '+(zeroY+height-8)+' Z';var tipY=value>=0?Math.max(4,y-62):Math.min(h-70,zeroY+height+12);return '<g class="simple-column"><path class="pay-bar '+(value<0?'negative':'positive')+'" d="'+path+'"><title>'+esc(label+': '+fmt(value)+' đ')+'</title></path><text class="pay-value" x="'+x+'" y="'+(value>=0?y-10:zeroY+height+18)+'">'+(value<0?'-':'')+shortValue+'</text>'+(value<0?'<text class="pay-negative-note" x="'+x+'" y="'+(zeroY+height+31)+'">Cần kiểm tra</text>':'')+'<text class="pay-month" x="'+x+'" y="289">'+esc(label)+'</text><g class="pay-tooltip"><rect x="'+(x-86)+'" y="'+tipY+'" width="172" height="48" rx="8"></rect><path d="M '+(x-6)+' '+(value>=0?tipY+48:tipY)+' l 6 6 6 -6"></path><text x="'+x+'" y="'+(tipY+19)+'">'+esc(label)+'</text><text x="'+x+'" y="'+(tipY+36)+'">'+esc(fmt(value)+' đ · '+changeText)+'</text></g><rect class="pay-hit-area" x="'+(x-cell/2)+'" y="0" width="'+cell+'" height="300"></rect></g>'}).join('');
 var trend=points.map(function(point,i){return(i?'L ':'M ')+point.x.toFixed(1)+' '+point.y.toFixed(1)}).join('');
 return '<div class="payroll-chart"><div class="payroll-frame"><div class="payroll-yaxis">'+axis+'</div><div class="payroll-scroll"><svg viewBox="0 0 '+w+' '+h+'" style="'+(data.length>6?'width:'+w+'px;':'')+'" role="img" aria-label="Quỹ lương thực nhận theo kỳ"><defs><linearGradient id="payPositiveGradient" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#2d9cdb"></stop><stop offset="100%" stop-color="#1a73b8"></stop></linearGradient></defs>'+grid+'<line class="pay-zero-line" x1="0" y1="'+zeroY+'" x2="'+w+'" y2="'+zeroY+'"></line><path class="pay-trend" d="'+trend+'"></path>'+marks+'</svg></div></div><div class="payroll-caption"><span><i class="pay-legend positive"></i>Thực nhận</span><span><i class="pay-legend negative"></i>Âm / bất thường</span><label><input type="checkbox" checked onchange="this.closest(\'.payroll-chart\').classList.toggle(\'trend-off\',!this.checked)"> Đường xu hướng</label></div></div>';
}
function payrollColumns(data) {
 if (!data || !data.length) return '<div class="payroll-empty"><svg viewBox="0 0 120 80" aria-hidden="true"><rect x="18" y="42" width="16" height="20" rx="3"></rect><rect x="52" y="28" width="16" height="34" rx="3"></rect><rect x="86" y="50" width="16" height="12" rx="3"></rect><path d="M10 63h100"></path></svg><b>Chưa có dữ liệu quỹ lương</b><span>Chốt kỳ lương đầu tiên để xem biểu đồ</span></div>';
 var values = data.map(function (item) { return Number(item.net) || 0; });
 var rawMin = Math.min.apply(null, values.concat([0]));
 var rawMax = Math.max.apply(null, values.concat([0]));
 var rawRange = Math.max(rawMax - rawMin, 1);
 var roughStep = rawRange / 4;
 var power = Math.pow(10, Math.floor(Math.log10(roughStep)));
 var normalized = roughStep / power;
 var factor = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 2.5 ? 2.5 : normalized <= 5 ? 5 : 10;
 var step = factor * power;
 var minValue = Math.floor(rawMin / step) * step;
 var maxValue = Math.ceil(rawMax / step) * step;
 if (minValue === maxValue) maxValue = minValue + step;
 var range = maxValue - minValue;
 var h = 300, top = 24, bottom = 264, plotHeight = bottom - top;
 var w = Math.max(760, data.length * 180), left = 22, right = w - 22;
 var cell = (right - left) / data.length;
 var zeroY = top + (maxValue / range) * plotHeight;
 var barWidth = Math.min(56, Math.max(44, cell * .25));
 var ticks = [];
 for (var tick = minValue; tick <= maxValue + step * .01; tick += step) ticks.push(tick);
 function axisLabel(value) {
   if (Math.abs(value) >= 1000000) return (value / 1000000).toLocaleString('vi-VN', { maximumFractionDigits: 1 }) + ' tr';
   return fmt(value);
 }
 var grid = ticks.map(function (tick) {
   var y = top + (maxValue - tick) / range * plotHeight;
   return '<line class="pay-grid-line' + (Math.abs(tick) < .001 ? ' zero' : '') + '" x1="0" y1="' + y.toFixed(2) + '" x2="' + w + '" y2="' + y.toFixed(2) + '"></line>';
 }).join('');
 var axis = ticks.slice().reverse().map(function (tick) {
   var y = top + (maxValue - tick) / range * plotHeight;
   return '<span style="top:' + y.toFixed(2) + 'px">' + esc(axisLabel(tick)) + '</span>';
 }).join('');
 var marks = data.map(function (item, index) {
   var value = Number(item.net) || 0;
   var x = left + cell * (index + .5);
   var height = Math.abs(value) / range * plotHeight;
   var y = value >= 0 ? zeroY - height : zeroY;
   var month = String(item.month || '');
   var label = month.length >= 7 ? 'Tháng ' + month.slice(5, 7) : month;
   var shortValue = (Math.abs(value) / 1000000).toLocaleString('vi-VN', { maximumFractionDigits: 1 }) + ' tr';
   var x1 = x - barWidth / 2, x2 = x + barWidth / 2;
   var path = value >= 0
     ? 'M ' + x1 + ' ' + (y + 8) + ' Q ' + x1 + ' ' + y + ' ' + (x1 + 8) + ' ' + y + ' L ' + (x2 - 8) + ' ' + y + ' Q ' + x2 + ' ' + y + ' ' + x2 + ' ' + (y + 8) + ' L ' + x2 + ' ' + zeroY + ' L ' + x1 + ' ' + zeroY + ' Z'
     : 'M ' + x1 + ' ' + zeroY + ' L ' + x2 + ' ' + zeroY + ' L ' + x2 + ' ' + (y + height - 8) + ' Q ' + x2 + ' ' + (y + height) + ' ' + (x2 - 8) + ' ' + (y + height) + ' L ' + (x1 + 8) + ' ' + (y + height) + ' Q ' + x1 + ' ' + (y + height) + ' ' + x1 + ' ' + (y + height - 8) + ' Z';
   var valueY = value >= 0 ? Math.max(15, y - 9) : Math.min(h - 42, y + height + 17);
   return '<g class="simple-column"><path class="pay-bar ' + (value < 0 ? 'negative' : 'positive') + '" d="' + path + '"><title>' + esc(label + ': ' + fmt(value) + ' đ') + '</title></path><text class="pay-value" x="' + x + '" y="' + valueY + '">' + (value < 0 ? '-' : '') + shortValue + '</text>' + (value < 0 ? '<text class="pay-negative-note" x="' + x + '" y="' + (valueY + 14) + '">Cần kiểm tra</text>' : '') + '<text class="pay-month" x="' + x + '" y="289">' + esc(label) + '</text></g>';
 }).join('');
 return '<div class="payroll-chart"><div class="payroll-frame"><div class="payroll-yaxis">' + axis + '</div><div class="payroll-scroll"><svg viewBox="0 0 ' + w + ' ' + h + '" style="' + (data.length > 6 ? 'width:' + w + 'px;' : '') + '" role="img" aria-label="Quỹ lương thực nhận theo kỳ"><defs><linearGradient id="payPositiveGradientSimple" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#2d9cdb"></stop><stop offset="100%" stop-color="#1a73b8"></stop></linearGradient></defs>' + grid + '<line class="pay-zero-line" x1="0" y1="' + zeroY.toFixed(2) + '" x2="' + w + '" y2="' + zeroY.toFixed(2) + '"></line>' + marks + '</svg></div></div><div class="payroll-caption"><span><i class="pay-legend positive"></i>Thực nhận</span><span><i class="pay-legend negative"></i>Âm / bất thường</span></div></div>';
}
function stTag(s) {
  var c = { 'Đã duyệt': 't-ok', 'Chờ duyệt': 't-wa', 'Chờ quản lý': 't-wa', 'Chờ HR': 't-wa', 'Từ chối': 't-bad', 'Đã hủy': 't-off', 'Đã chốt': 't-ok', 'Nháp': 't-wa' }[s];
  return '<span class="tag ' + (c || '') + '">' + esc(s) + '</span>';
}
function bars(list, fmtVal) {
  var max = Math.max.apply(null, list.map(function (x) { return x.v; }).concat([1])), total = list.reduce(function (sum, x) { return sum + Number(x.v || 0); }, 0);
  return list.map(function (x) {
    var percent = total ? Math.round(Number(x.v || 0) / total * 100) : 0;
    return '<div class="brow"><span class="bl">' + esc(x.n) + '<small>' + percent + '% tổng số</small></span><span class="trk"><i style="width:' + Math.max(3, Math.round(x.v / max * 100)) + '%"></i></span><b>' + (fmtVal ? fmtVal(x.v) : x.v) + '</b></div>';
  }).join('') + (list.length === 1 && list[0].n === 'Chưa phân bổ' ? '<p class="mut">Hãy gán phòng ban cho nhân viên để theo dõi chi tiết hơn.</p>' : '');
}

/* ================= TỔNG QUAN ================= */
function vDashSimple(d, attendanceMode, supplemental) {
  var h = '', now = new Date(), hr = now.getHours();
  var hello = hr < 11 ? 'Chào buổi sáng' : hr < 14 ? 'Chào buổi trưa' : hr < 18 ? 'Chào buổi chiều' : 'Chào buổi tối';
  var dowName = ['Chủ nhật', 'Thứ hai', 'Thứ ba', 'Thứ tư', 'Thứ năm', 'Thứ sáu', 'Thứ bảy'][now.getDay()];
  var sub = dowName + ', ' + dmy(d.today) + '/' + d.today.slice(0, 4) + (d.pending_for_me ? '. Có ' + d.pending_for_me + ' đơn nghỉ đang chờ bạn duyệt' : '');
  var monthSummary = supplemental && supplemental.summary ? supplemental.summary : {};
  var progressTotal = me.role === 'employee' ? Number(monthSummary.std_days || 0) : Number(d.headcount || 0);
  var progressDone = me.role === 'employee'
    ? Number(monthSummary.present || 0) + Number(monthSummary.paid_leave || 0)
    : Number(d.present_today || 0);
  var progressRatio = progressTotal ? Math.min(100, Math.round(progressDone / progressTotal * 100)) : 0;
  var progressCirc = 263.89;
  var chk = '';
  if (d.my_today) {
    var t = d.my_today;
    chk = '<div class="chk"><div><small>' + ico('clock') + 'Chấm công hôm nay</small><b>' +
      (t.check_in ? 'Vào ' + t.check_in + (t.check_out ? ' · Ra ' + t.check_out : '') : 'Chưa check-in') + '</b></div>' +
      (!t.check_in ? '<button class="btn acc" onclick="doCheck(\'check-in\')">Check-in</button>' :
        !t.check_out ? '<button class="btn acc" onclick="doCheck(\'check-out\')">Check-out</button>' : '<span class="tag t-ok">Đã xong hôm nay</span>') + '</div>';
  }
  if (attendanceMode.mode !== 'emergency' && chk) chk = chk.replace(/<button class="btn acc"[^>]*>[^<]*<\/button>/, '<button class="btn acc" onclick="go(\'kiosk\')">Quét khuôn mặt</button>');
  if (attendanceMode.mode === 'emergency') h += '<div class="card simple-emergency"><b>Đang bật chế độ chấm công khẩn cấp</b><p class="mut">Bạn có thể chấm công bằng tay trong thời gian được Admin cho phép.</p></div>';
  h += '<section class="hero"><button class="notify-bell" id="notifyBell" onclick="go(\'notifications\')" aria-label="Mở thông báo" title="Thông báo">' + ico('bell') + '</button><div class="hero-copy"><div class="eyebrow">' + esc(ROLES[me.role] || 'HRM') + ' · HÔM NAY</div><h1>' + hello + ', ' + esc(me.name.trim().split(/\s+/).pop()) + '</h1><p>' + esc(sub) + '</p>' + (chk || '') + '</div><div class="hero-side"><div class="hero-clock"><span class="hero-clock-label">Giờ hiện tại</span><strong id="dashboardClock">--:--:--</strong></div><div class="hero-progress"><svg viewBox="0 0 100 100" role="img" aria-label="Tiến độ tháng"><circle class="progress-track" cx="50" cy="50" r="42"></circle><circle class="progress-value" cx="50" cy="50" r="42" stroke-dasharray="' + (progressCirc * progressRatio / 100).toFixed(2) + ' ' + progressCirc + '"></circle></svg><div><strong>' + progressRatio + '%</strong><span>' + progressDone + '/' + progressTotal + ' ngày</span></div></div></div></section>';
  var k = '';
  if (me.role === 'manager' && d.headcount !== undefined) {
    k += kpi('Nhân sự', d.headcount, '', 'people') + kpi('Đi làm hôm nay', d.present_today, '', 'check') + kpi('Nghỉ phép hôm nay', d.on_leave_today, '', 'leave') + kpi('Mới vào 30 ngày', d.new_hires_30d, '', 'spark');
    k += kpi('Đơn chờ tôi duyệt', d.pending_for_me, '', 'doc');
  }
  if (d.my_leave) k += kpi('Phép năm còn lại', d.my_leave.remaining, 'đã dùng ' + d.my_leave.used + ' / ' + d.my_leave.quota, 'leave') + kpi('Đơn của tôi đang chờ', d.my_pending, '', 'hourglass');
  if (k) h += '<div class="kpis">' + k + '</div>';

  var today = d.today || new Date().toISOString().slice(0, 10);
  if (me.role === 'employee' && d.my_leave) {
    var monthSummary = supplemental.summary || {}, credited = Number(monthSummary.present || 0) + Number(monthSummary.paid_leave || 0), standard = Number(monthSummary.std_days || 0), progress = standard ? Math.min(100, Math.round(credited / standard * 100)) : 0;
    h += '<div class="dash-grid"><section class="dash-panel"><h2>Chấm công tháng ' + thisMonth() + '</h2><div class="mut">' + credited + ' / ' + standard + ' ngày công được ghi nhận</div><div class="dash-progress"><i style="width:' + progress + '%"></i></div><div class="dash-stats"><div class="dash-stat"><b>' + Number(monthSummary.present || 0) + '</b><small>Ngày đi làm</small></div><div class="dash-stat"><b>' + Number(monthSummary.paid_leave || 0) + '</b><small>Nghỉ có lương</small></div><div class="dash-stat"><b>' + Number(monthSummary.absent || 0) + '</b><small>Ngày vắng</small></div></div></section><section class="dash-panel"><h2>Lối tắt</h2><div class="dash-shortcuts"><button class="dash-shortcut" onclick="go(\'att\')">' + ico('clock') + 'Bảng công</button><button class="dash-shortcut" onclick="go(\'leave\')">' + ico('leave') + 'Đơn nghỉ phép</button><button class="dash-shortcut" onclick="go(\'overtime\')">' + ico('clock') + 'Đề nghị tăng ca</button><button class="dash-shortcut" onclick="go(\'pay\')">' + ico('pay') + 'Phiếu lương</button></div></section></div>';
    var myToday = d.my_today || {};
    h += '<div class="simple-extra-grid"><section class="simple-info-card"><h2>Ngày của tôi</h2><div class="simple-metric-list">' +
      '<div class="simple-metric-row"><span>Giờ vào</span><strong>' + esc(myToday.check_in || 'Chưa ghi nhận') + '</strong></div>' +
      '<div class="simple-metric-row"><span>Giờ ra</span><strong>' + esc(myToday.check_out || 'Chưa ghi nhận') + '</strong></div>' +
      '<div class="simple-metric-row"><span>Phép năm còn lại</span><strong>' + fmt(d.my_leave.remaining || 0) + ' ngày</strong></div>' +
      '</div></section><section class="simple-info-card"><h2>Tóm tắt tháng này</h2><div class="simple-metric-list">' +
      '<div class="simple-metric-row"><span>Ngày công</span><strong>' + fmt(monthSummary.present || 0) + '</strong></div>' +
      '<div class="simple-metric-row"><span>Nghỉ có lương</span><strong>' + fmt(monthSummary.paid_leave || 0) + '</strong></div>' +
      '<div class="simple-metric-row"><span>Ngày vắng</span><strong>' + fmt(monthSummary.absent || 0) + '</strong></div>' +
      '</div></section></div>';
  } else if (me.role === 'manager') {
    var pendingLeave = supplemental[0].filter(function (row) { return row.can_decide; }).map(function (row) { return { type: 'Nghỉ phép', name: row.name, description: row.from_date + (row.to_date !== row.from_date ? ' → ' + row.to_date : ''), href: 'leave', date: row.from_date }; });
    var pendingOvertime = supplemental[1].filter(function (row) { return row.can_decide; }).map(function (row) { return { type: 'Tăng ca', name: row.name, description: row.date + ' · ' + row.hours + ' giờ', href: 'overtime', date: row.date }; });
    var pendingRows = pendingLeave.concat(pendingOvertime).sort(function (a, b) { return a.date.localeCompare(b.date); }).slice(0, 5), pendingCount = pendingLeave.length + pendingOvertime.length;
    h += '<div class="dash-grid"><section class="dash-panel"><h2>Cần bạn xử lý <span class="mut">(' + pendingCount + ')</span></h2>' + (pendingRows.length ? '<div class="dash-list">' + pendingRows.map(function (row) { return '<div class="dash-row"><div class="dash-row-main"><b>' + esc(row.type) + ' · ' + esc(row.name) + '</b><small>' + esc(row.description) + '</small></div><button class="btn g s" onclick="go(\'' + row.href + '\')">Mở</button></div>'; }).join('') + '</div>' : '<p class="mut">Hiện không có đơn nghỉ hoặc tăng ca cần bạn duyệt.</p>') + '</section><section class="dash-panel"><h2>Truy cập nhanh</h2><div class="dash-shortcuts"><button class="dash-shortcut" onclick="go(\'att\')">' + ico('clock') + 'Bảng chấm công</button><button class="dash-shortcut" onclick="go(\'leave\')">' + ico('leave') + 'Đơn nghỉ phép</button><button class="dash-shortcut" onclick="go(\'overtime\')">' + ico('clock') + 'Đơn tăng ca</button><button class="dash-shortcut" onclick="go(\'emps\')">' + ico('people') + 'Hồ sơ nhân viên</button></div></section></div>';
    var approvedLeaves = supplemental[0].filter(function (row) { return row.status === 'Đã duyệt' && row.to_date >= today; }).sort(function (a, b) { return a.from_date.localeCompare(b.from_date); }).slice(0, 4);
    var notRecorded = Math.max(0, Number(d.headcount || 0) - Number(d.present_today || 0) - Number(d.on_leave_today || 0));
    h += '<div class="simple-extra-grid"><section class="simple-info-card"><h2>Đội nhóm hôm nay</h2><div class="simple-metric-list">' +
      '<div class="simple-metric-row"><span>Đã ghi nhận đi làm</span><strong>' + fmt(d.present_today || 0) + ' / ' + fmt(d.headcount || 0) + '</strong></div>' +
      '<div class="simple-metric-row"><span>Đi muộn</span><strong class="simple-warning">' + fmt(d.late_today || 0) + '</strong></div>' +
      '<div class="simple-metric-row"><span>Chưa ghi nhận</span><strong>' + fmt(notRecorded) + '</strong></div>' +
      '</div></section><section class="simple-info-card"><h2>Lịch nghỉ sắp tới</h2>' +
      (approvedLeaves.length ? approvedLeaves.map(function (row) { return '<div class="simple-item"><span><b>' + esc(row.name) + '</b><small>' + esc(row.type || 'Nghỉ phép') + '</small></span><strong>' + esc(row.from_date) + (row.to_date !== row.from_date ? ' → ' + esc(row.to_date) : '') + '</strong></div>'; }).join('') : '<p class="mut">Chưa có lịch nghỉ đã duyệt sắp tới.</p>') +
      '</section></div>';
  }
  $('v').className = 'dashboard-simple';
  $('v').innerHTML = h || '<p class="mut">Chưa có dữ liệu.</p>';
  startDashboardClock();
  animateDashboardCounters();
}

async function vDash() {
  var d = await api('/dashboard'), h = '';
  var attendanceMode = await api('/attendance-mode').catch(function () { return { mode: 'face_required', reason: '', until: null }; });
  var supplemental = me.role === 'employee'
    ? await api('/attendance/month?month=' + thisMonth()).then(function(rows){return rows[0]?api('/attendance/month/'+rows[0].employee_id+'?month='+thisMonth()):{summary:{},days:[]}})
    : await Promise.all([api('/leave'), api('/overtime')]);
  if (me.role === 'employee' || me.role === 'manager') return vDashSimple(d, attendanceMode, supplemental);
  var now = new Date(), hr = now.getHours();
  var hello = hr < 11 ? 'Chào buổi sáng' : hr < 14 ? 'Chào buổi trưa' : hr < 18 ? 'Chào buổi chiều' : 'Chào buổi tối';
  var dowName = ['Chủ nhật', 'Thứ hai', 'Thứ ba', 'Thứ tư', 'Thứ năm', 'Thứ sáu', 'Thứ bảy'][now.getDay()];
  var sub = dowName + ', ' + dmy(d.today) + '/' + d.today.slice(0, 4) + (d.pending_for_me ? '. Có ' + d.pending_for_me + ' đơn nghỉ đang chờ bạn duyệt' : '');
  var chk = '';
  if (d.my_today) {
    var t = d.my_today;
    chk = '<div class="chk"><div><small>' + ico('clock') + 'Chấm công hôm nay</small><b>' +
      (t.check_in ? 'Vào ' + t.check_in + (t.check_out ? ' · Ra ' + t.check_out : '') : 'Chưa check-in') + '</b></div>' +
      (!t.check_in ? '<button class="btn acc" onclick="doCheck(\'check-in\')">Check-in</button>'
        : !t.check_out ? '<button class="btn acc" onclick="doCheck(\'check-out\')">Check-out</button>' : '<span class="tag t-ok">Đã xong hôm nay</span>') + '</div>';
  }
  if (me.role !== 'admin' && me.role !== 'hr' && attendanceMode.mode !== 'emergency' && chk) {
    chk = chk.replace(/<button class="btn acc"[^>]*>[^<]*<\/button>/, '<button class="btn acc" onclick="go(\'kiosk\')">Quét khuôn mặt</button>');
  }
  if (me.role !== 'admin' && me.role !== 'hr' && attendanceMode.mode === 'emergency') {
    h += '<div class="card" style="border-left:4px solid var(--wa);margin-bottom:12px"><b>Đang bật chế độ chấm công khẩn cấp</b><p class="mut">Bạn có thể chấm công bằng tay trong thời gian được Admin cho phép. Bản ghi sẽ được đánh dấu để HR rà soát.</p></div>';
  }
  var totalPeople=Math.max(0,Number(d.headcount||0)),checkedIn=Math.min(totalPeople,Math.max(0,Number(d.present_today||0))),ratio=totalPeople?Math.round(checkedIn/totalPeople*100):0,circ=263.89;
  h += '<section class="hero"><div class="hero-copy"><div class="eyebrow">'+esc(ROLES[me.role]||'HRM')+' · HÔM NAY</div><h1>' + hello + ', ' + esc(me.name.trim().split(/\s+/).pop()) + '</h1><p>' + esc(sub) + '</p>' + (chk || '') + '</div><div class="hero-side"><div class="hero-clock"><span class="hero-clock-label">Giờ hiện tại</span><strong id="dashboardClock">--:--:--</strong></div><div class="hero-progress"><svg viewBox="0 0 100 100" role="img" aria-label="Tỷ lệ đi làm hôm nay"><circle class="progress-track" cx="50" cy="50" r="42"></circle><circle class="progress-value" cx="50" cy="50" r="42" stroke-dasharray="'+(circ*ratio/100).toFixed(2)+' '+circ+'"></circle></svg><div><strong>'+ratio+'%</strong><span>'+checkedIn+'/'+totalPeople+' đi làm</span></div></div></div></section>';
  h = h.replace('<section class="hero">', '<section class="hero"><button class="notify-bell" id="notifyBell" onclick="go(\'notifications\')" aria-label="Mở thông báo" title="Thông báo">' + ico('bell') + '</button>');
  var k = '';
  if (d.headcount !== undefined) {
    k += kpi('Nhân sự', d.headcount, '', 'people') + kpi('Đi làm hôm nay', d.present_today, '', 'check') + kpi('Nghỉ phép hôm nay', d.on_leave_today, '', 'leave') + kpi('Mới vào 30 ngày', d.new_hires_30d, '', 'spark');
  }
  if (d.pending_for_me !== undefined) k += kpi('Đơn chờ tôi duyệt', d.pending_for_me, '', 'doc');
  if (d.my_leave) k += kpi('Phép năm còn lại', d.my_leave.remaining, 'đã dùng ' + d.my_leave.used + ' / ' + d.my_leave.quota, 'leave') + kpi('Đơn của tôi đang chờ', d.my_pending, '', 'hourglass');
  if (k) h += '<div class="kpis">' + k + '</div>';
  if(me.role==='employee'&&d.my_leave){
    var monthSummary=supplemental.summary||{}, credited=Number(monthSummary.present||0)+Number(monthSummary.paid_leave||0), standard=Number(monthSummary.std_days||0);
    var progress=standard?Math.min(100,Math.round(credited/standard*100)):0;
    h+='<div class="dash-grid"><section class="dash-panel"><h2>Chấm công tháng '+thisMonth()+'</h2>'+
      '<div class="mut">'+credited+' / '+standard+' ngày công được ghi nhận</div><div class="dash-progress"><i style="width:'+progress+'%"></i></div><div class="heatmap-title"><b>Lịch chấm công tháng</b><span>'+progress+'% hoàn thành</span></div>'+attendanceHeatmap(supplemental.days,thisMonth())+
      '<div class="dash-stats"><div class="dash-stat"><b>'+Number(monthSummary.present||0)+'</b><small>Ngày đi làm</small></div>'+
      '<div class="dash-stat"><b>'+Number(monthSummary.paid_leave||0)+'</b><small>Nghỉ có lương</small></div>'+
      '<div class="dash-stat"><b>'+Number(monthSummary.absent||0)+'</b><small>Ngày vắng</small></div></div></section>'+
      '<section class="dash-panel"><h2>Lối tắt</h2><div class="dash-shortcuts">'+
      '<button class="dash-shortcut" onclick="go(&quot;att&quot;)">'+ico('clock')+'Bảng công</button>'+
      '<button class="dash-shortcut" onclick="go(&quot;leave&quot;)">'+ico('leave')+'Đơn nghỉ phép</button>'+
      '<button class="dash-shortcut" onclick="go(&quot;overtime&quot;)">'+ico('clock')+'Đề nghị tăng ca</button>'+
      '<button class="dash-shortcut" onclick="go(&quot;pay&quot;)">'+ico('pay')+'Phiếu lương</button></div></section></div>';
  }else if(me.role!=='employee'){
    var pendingLeave=supplemental[0].filter(function(row){return row.can_decide}).map(function(row){return{type:'Nghỉ phép',name:row.name,description:row.from_date+(row.to_date!==row.from_date?' → '+row.to_date:''),href:'leave',date:row.from_date,id:row.id}});
    var pendingOvertime=supplemental[1].filter(function(row){return row.can_decide}).map(function(row){return{type:'Tăng ca',name:row.name,description:row.date+' · '+row.hours+' giờ',href:'overtime',date:row.date,id:row.id}});
    var pendingRows=pendingLeave.concat(pendingOvertime).sort(function(a,b){return a.date.localeCompare(b.date)}).slice(0,5);
    var pendingCount=pendingLeave.length+pendingOvertime.length;
    h+='<div class="role-pulse"><div><span class="role-pulse-label">Đội nhóm hôm nay</span><strong>'+fmt(d.present_today||0)+' <small>/ '+fmt(d.headcount||0)+' đi làm</small></strong></div><div class="pulse-item"><i class="pulse-dot late"></i><span>Đi muộn</span><b>'+fmt(d.late_today||0)+'</b></div><div class="pulse-item"><i class="pulse-dot leave"></i><span>Nghỉ phép</span><b>'+fmt(d.on_leave_today||0)+'</b></div></div>';
    h+='<div class="dash-grid"><section class="dash-panel inbox-panel"><h2>Cần bạn xử lý <span class="mut">('+pendingCount+(pendingCount>=500?'+':'')+')</span></h2>'+
      (pendingRows.length?'<div class="dash-list">'+pendingRows.map(function(row){var leaveRow=row.href==='leave';return'<div class="dash-row inbox-row"><div class="inbox-avatar">'+avatar(row.name)+'</div><div class="dash-row-main"><span class="inbox-type '+(leaveRow?'leave':'overtime')+'">'+esc(row.type)+'</span><b>'+esc(row.name)+'</b><small>'+esc(row.description)+'</small></div><div class="dash-actions">'+(leaveRow?'<button class="btn s inbox-approve" onclick="lvOk('+row.id+')">Duyệt</button><button class="btn r s" onclick="lvNo('+row.id+')">Từ chối</button>':'<button class="btn s inbox-approve" onclick="otDecide('+row.id+',\'approve\')">Duyệt</button><button class="btn r s" onclick="otDecide('+row.id+',\'reject\')">Từ chối</button>')+'</div></div>'}).join('')+'</div>':'<div class="empty-state"><div class="empty-art">✓</div><p>Hộp thư đã sạch.</p><small>Không có đơn nào cần bạn xử lý.</small></div>')+
      '</section><section class="dash-panel"><h2>Truy cập nhanh</h2><div class="dash-shortcuts">'+
      '<button class="dash-shortcut" onclick="go(&quot;att&quot;)">'+ico('clock')+'Bảng chấm công</button>'+
      '<button class="dash-shortcut" onclick="go(&quot;leave&quot;)">'+ico('leave')+'Đơn nghỉ phép</button>'+
      '<button class="dash-shortcut" onclick="go(&quot;overtime&quot;)">'+ico('clock')+'Đơn tăng ca</button>'+
      '<button class="dash-shortcut" onclick="go(&quot;emps&quot;)">'+ico('people')+'Hồ sơ nhân viên</button></div></section></div>';
  }
  if (d.by_department && d.by_department.length) {
    h += '<div class="grid"><div class="card"><h2>Nhân sự theo phòng ban</h2>' + bars(d.by_department.map(function (x) { return { n: x.name, v: x.count }; })) + '</div>' +
      '<div class="card"><h2>Theo trạng thái</h2>' + bars(d.by_status.map(function (x) { return { n: x.name, v: x.count }; })) + '</div></div>';
  }
  if(d.headcount!==undefined){
    var late=Number(d.late_today||0),present=Number(d.present_today||0),leave=Number(d.on_leave_today||0);
    var onTime=Math.max(0,present-late),notRecorded=Math.max(0,Number(d.headcount)-onTime-late-leave);
    h+='<div class="card"><h2>Tình hình chấm công hôm nay</h2>'+doughnutChart([
      {name:'Đi làm đúng giờ',value:onTime},{name:'Đi muộn',value:late},{name:'Nghỉ phép',value:leave},{name:'Chưa ghi nhận',value:notRecorded}
    ],d.headcount)+'</div>';
  }
  if (d.payroll_trend) {
    h += '<div class="card payroll-card"><h2>Quỹ lương thực nhận (các kỳ đã chốt)<span class="chart-legend"><i class="pay-legend positive"></i>Thực nhận <i class="pay-legend negative"></i>Âm</span></h2>' + payrollColumns(d.payroll_trend) + '</div>';
  }
  $('v').className = (me.role === 'admin' || me.role === 'hr') ? '' : 'dashboard-simple';
  $('v').innerHTML = h || '<p class="mut">Chưa có dữ liệu.</p>';startDashboardClock();animateDashboardCounters();
}
async function doCheck(k) { try { await api('/attendance/' + k, 'POST'); toast(k==='check-in'?'Đã check-in thành công':'Đã check-out thành công','success'); render(); } catch (e) { fail(e); } }

/* ================= CHẤM CÔNG ================= */
async function vAtt() {
  var h = '<div class="bar"><input type="month" style="width:auto;flex:none" value="' + attM + '" onchange="if(this.value){attM=this.value;attEmp=null;attPage=1;render()}">' +
    (!attEmp ? '<input id="attSearch" placeholder="Tìm tên, mã nhân viên hoặc phòng ban..." value="' + esc(attQ) + '" oninput="filterRender(\'attSearch\',\'attQ\',\'attPage\')">' : '') +
    (!attEmp&&me.role!=='employee'?'<select style="width:auto" onchange="attDept=this.value;attPage=1;render()"><option value="">Tất cả phòng ban</option>'+depts.map(function(d){return '<option value="'+d.id+'"'+(String(d.id)===attDept?' selected':'')+'>'+esc(d.name)+'</option>'}).join('')+'</select>':'')+
    '<button class="btn g" onclick="downloadCsv(\'/attendance/export?month=' + attM + (attDept?'&department_id='+encodeURIComponent(attDept):'') + '\').catch(fail)">Xuất CSV</button>' +
    (mng() ? '<button class="btn g" onclick="attImp()">Import file chấm công</button>' : '') + '</div>';
  var l = [];
  var manualPending = mng() ? await api('/attendance/manual-requests?status=pending').catch(function () { return []; }) : [];
  if (!attEmp) {
    l = await api('/attendance/month?month=' + attM + (attDept?'&department_id='+encodeURIComponent(attDept):''));
    if (me.role === 'employee' && l.length === 1) attEmp = l[0].employee_id;
  }
  if (attEmp) {
    var r = await api('/attendance/month/' + attEmp + '?month=' + attM), s = r.summary;
    h += '<div class="card"><h2>' + esc(r.employee.name) + ' <span class="mut">(' + esc(r.employee.code) + ') · tháng ' + attM.slice(5) + '/' + attM.slice(0, 4) + '</span></h2>' +
      '<div class="kpis">' + kpi('Công chuẩn', s.std_days, '', 'logs') + kpi('Đi làm', s.present, '', 'check') + kpi('Nghỉ phép', s.paid_leave, '', 'leave') + kpi('Nghỉ không lương', s.unpaid_leave, '', 'sun') + kpi('Vắng', s.absent, '', 'doc') + kpi('Đi muộn', s.late, '', 'clock') + '</div>' +
      (me.role !== 'employee' ? '<button class="btn g s" onclick="attEmp=null;render()">← Danh sách</button>' : '') +
      '<div class="tw" style="margin-top:10px"><table><tr><th>Ngày</th><th>Giờ vào</th><th>Giờ ra</th><th>Số giờ</th><th>Trạng thái</th><th></th></tr>' +
      r.days.map(function (x) {
        var cls = /Vắng/.test(x.status) ? 't-bad' : /muộn|Thiếu/.test(x.status) ? 't-wa' : x.status === 'Đi làm' ? 't-ok' : '';
        return '<tr' + (x.workday ? '' : ' class="dim"') + '><td>' + DOW[x.dow] + ' ' + dmy(x.date) + '</td><td>' + (x.check_in || '') + '</td><td>' + (x.check_out || '') + '</td><td>' + (x.hours != null ? x.hours.toFixed(1) : '') +
          '</td><td>' + (x.status ? '<span class="tag ' + cls + '">' + esc(x.status) + '</span>' : '') + (x.note ? ' <span class="mut">' + esc(x.note) + '</span>' : '') + '</td><td>' +
          (mng() ? '<button class="btn g s" onclick="attEdit(' + r.employee.id + ',\'' + x.date + '\',\'' + (x.check_in || '') + '\',\'' + (x.check_out || '') + '\')">Sửa</button>' : '') + '</td></tr>';
      }).join('') + '</table></div></div>';
  } else {
    var filtered = l.filter(function (row) {
      var query = attQ.trim().toLocaleLowerCase('vi');
      return !query || [row.name, row.code, row.department].some(function (value) { return String(value || '').toLocaleLowerCase('vi').indexOf(query) >= 0; });
    });
    var page = pageData(filtered, attPage, 12);attPage=page.page;
    h += '<div class="card tw"><table><tr><th>Mã</th><th>Họ tên</th><th>Phòng ban</th><th>Công chuẩn</th><th>Đi làm</th><th>Nghỉ phép</th><th>Nghỉ KL</th><th>Vắng</th><th>Đi muộn</th><th></th></tr>' +
      page.items.map(function (x) {
        return '<tr><td class="mut">' + esc(x.code) + '</td><td><div class="who">' + avatar(x.name) + '<b>' + esc(x.name) + '</b></div></td><td>' + esc(x.department || '-') + '</td><td>' + x.std_days + '</td><td>' + x.present + '</td><td>' + x.paid_leave + '</td><td>' + x.unpaid_leave + '</td><td>' +
          (x.absent ? '<span class="tag t-bad">' + x.absent + '</span>' : 0) + '</td><td>' + x.late + '</td><td><button class="btn g s" onclick="attEmp=' + x.employee_id + ';render()">Chi tiết</button></td></tr>';
      }).join('') + (filtered.length ? '' : '<tr><td colspan="10" class="empty">Không tìm thấy nhân viên phù hợp với bộ lọc.</td></tr>') + '</table>' + pageBar(page.page,page.count,page.total,'attendance') + '</div>' +
      '<p class="mut">Quy ước: đi làm từ 4 giờ trở lên = 1 công, dưới 4 giờ = 0,5 công. Ngày hôm nay chưa tính vắng.</p>';
  }
  if (me.role === 'employee') h += '<div class="card"><h2>Cần hỗ trợ chấm công?</h2><p class="mut">Nếu Kiosk gặp sự cố, bạn có thể gửi yêu cầu để Manager/HR kiểm tra và duyệt.</p><button class="btn" onclick="attManualReq()">Gửi yêu cầu chấm công thủ công</button></div>';
  if (mng() && manualPending.length) h += '<div class="card"><h2>Yêu cầu chấm công thủ công</h2>' + manualPending.map(function (row) { return '<div class="li"><span><b>' + esc(row.employee_name) + ' · ' + esc(row.date) + '</b><small class="mut">' + esc(row.check_in) + (row.check_out ? ' → ' + esc(row.check_out) : '') + ' · ' + esc(row.reason) + '</small></span><span><button class="btn s" onclick="attManualDecision(' + row.id + ',\'approve\')">Duyệt</button> <button class="btn r s" onclick="attManualDecision(' + row.id + ',\'reject\')">Từ chối</button></span></div>'; }).join('') + '</div>';
  $('v').innerHTML = h;
}

/* ================= KIOSK FACE RECOGNITION ================= */
function kioskStop() {
  kioskSession += 1;
  if (kioskStream) { kioskStream.getTracks().forEach(function (track) { track.stop(); }); kioskStream = null; }
  kioskReady = false; kioskCapturingFrames = false; kioskActionName = '';
}
function kioskSetStatus(text, ok) {
  var node = $('kioskStatus'); if (node) { node.textContent = text; node.className = ok ? 'okm' : 'mut'; }
}
async function kioskStart(action) {
  var consent = $('kioskConsent');
  if (!consent || !consent.checked) { toast('Bạn cần đồng ý xử lý hình ảnh trong phiên hiện tại','error'); return; }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { kioskSetStatus('Trình duyệt chưa hỗ trợ camera. Hãy cấp quyền camera hoặc thử lại trên thiết bị khác.', false); return; }
  try {
    kioskStop(); kioskActionName = action;
    if (action === 'enroll') {
      kioskEnrollFrames = [];
      var counter = $('kioskSampleCount'); if (counter) counter.textContent = '0';
    }
    var session = kioskSession;
    var stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
    if (session !== kioskSession) { stream.getTracks().forEach(function (track) { track.stop(); }); return; }
    kioskStream = stream;
    var video = $('kioskVideo');
    video.srcObject = kioskStream;
    await video.play();
    if (session !== kioskSession) return;
    kioskReady = true;
    kioskSetStatus(action === 'enroll'
      ? 'Camera sẵn sàng. Hãy chụp đủ 3 ảnh rõ mặt để gửi HR duyệt.'
      : 'Camera sẵn sàng. Bạn có thể tiếp tục xác minh khuôn mặt.', true);
  } catch (e) {
    if (session === kioskSession) {
      kioskStop();
      kioskSetStatus('Không thể khởi động camera: ' + e.message, false);
    }
  }
}
function kioskCaptureJpeg(video) {
  if (!video || !video.videoWidth || !video.videoHeight) throw new Error('Camera chưa sẵn sàng.');
  var scale = Math.min(1, 640 / video.videoWidth, 480 / video.videoHeight);
  var canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  var context = canvas.getContext('2d');
  if (!context) throw new Error('Không thể xử lý ảnh camera.');
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  var quality = .78, frame = canvas.toDataURL('image/jpeg', quality);
  while (frame.length > 390000 && quality > .42) {
    quality -= .08;
    frame = canvas.toDataURL('image/jpeg', quality);
  }
  if (frame.length > 410000) throw new Error('Ảnh camera quá lớn. Hãy thử lại.');
  return frame;
}
async function kioskCaptureThreeFrames() {
  var video = $('kioskVideo'), frames = [];
  for (var index = 0; index < 3; index += 1) {
    frames.push(kioskCaptureJpeg(video));
    if (index < 2) await new Promise(function (resolve) { setTimeout(resolve, 300); });
  }
  return frames;
}
async function kioskPunch() {
  if (!['check-in', 'check-out'].includes(kioskActionName)) { toast('Hãy chọn check-in hoặc check-out trước.', 'error'); return; }
  if (!kioskReady) { toast('Hãy mở camera trước khi xác minh.', 'error'); return; }
  var session = kioskSession;
  try {
    var challenge = await api('/kiosk/challenge', 'POST', { action: kioskActionName });
    if (session !== kioskSession) return;
    kioskSetStatus('Đang chụp và xác minh khuôn mặt...', false);
    var frames = await kioskCaptureThreeFrames();
    if (session !== kioskSession) return;
    var verified = await api('/kiosk/verify', 'POST', {
      challenge_id: challenge.challenge_id,
      nonce: challenge.nonce,
      action: kioskActionName,
      frames: frames,
    });
    if (session !== kioskSession) return;
    if (!verified.matched) throw new Error('Khuôn mặt chưa khớp với hồ sơ đã duyệt.');
    if (session !== kioskSession) return;
    await api('/attendance/' + kioskActionName, 'POST', { kiosk: true, kiosk_proof: verified.kiosk_proof });
    toast(kioskActionName === 'check-in' ? 'Đã kiosk check-in' : 'Đã kiosk check-out','success'); kioskStop(); render();
  }
  catch (e) { fail(e); }
}
function attEdit(id, date, ci, co) {
  modal('Sửa công ngày ' + dmy(date) + '/' + date.slice(0, 4), [['check_in', 'Giờ vào', 'time'], ['check_out', 'Giờ ra', 'time'], ['note', 'Ghi chú']], { check_in: ci, check_out: co }, async function (v) {
    await api('/attendance', 'PUT', { employee_id: id, date: date, check_in: v.check_in, check_out: v.check_out, note: v.note });
  }, '<p class="mut">Để trống cả giờ vào và giờ ra để xóa dữ liệu ngày này.</p>');
}
function attManualReq() {
  var today = new Date().toISOString().slice(0, 10);
  modal('Gửi yêu cầu chấm công thủ công', [['date', 'Ngày cần chấm công', 'date'], ['check_in', 'Giờ vào', 'time'], ['check_out', 'Giờ ra (không bắt buộc)', 'time'], ['reason', 'Lý do', 'area']], { date: today }, async function (v) {
    await api('/attendance/manual-requests', 'POST', v);
  }, '<p class="mut">Yêu cầu sẽ chờ Manager/HR duyệt. Chỉ sau khi được duyệt mới được tính vào bảng công.</p>', 'Gửi yêu cầu');
}
function attManualDecision(id, action) {
  if (action === 'approve') return api('/attendance/manual-requests/' + id + '/decide', 'PUT', { action: action }).then(function () { render(); toast('Đã duyệt yêu cầu', 'success'); }).catch(fail);
  modal('Từ chối yêu cầu chấm công', [['note', 'Lý do từ chối', 'area']], {}, async function (v) {
    await api('/attendance/manual-requests/' + id + '/decide', 'PUT', { action: action, note: v.note });
  }, '', 'Từ chối');
}
function attImp() {
  modal('Import dữ liệu máy chấm công', [['csv', 'Dán dữ liệu, mỗi dòng một lượt chấm', 'area']], {}, async function (v) {
    var r = await api('/attendance/import', 'POST', { csv: v.csv });
    if (!r.errors.length) return null;
    return '+Đã nhập ' + r.imported + ' dòng. Dòng lỗi: ' + r.errors.slice(0, 6).join('; ');
  }, '<p class="mut">Cột: mã nhân viên, ngày, giờ vào, giờ ra<br>Ví dụ: NV010, 15/10/2026, 08:05, 17:32<br>Ngày dạng DD/MM/YYYY hoặc YYYY-MM-DD. Dữ liệu trùng ngày sẽ được ghi đè.</p>', 'Import');
}

/* ================= NGHỈ PHÉP ================= */
async function vLeave() {
  var res = await Promise.all([api('/leave/types'), api('/leave/balance').catch(function () { return null; }), api('/leave?status=' + encodeURIComponent(lvS))]);
  var types = res[0], bal = res[1], list = res[2], h = '';
  if (bal) {
    h += '<div class="kpis">' + kpi('Phép năm ' + bal.year, bal.quota, 'tổng số ngày', 'logs') + kpi('Đã nghỉ', bal.used, '', 'sun') + kpi('Đang chờ duyệt', bal.pending, '', 'hourglass') + kpi('Còn lại', bal.remaining, '', 'leave') + '</div>';
  }
  h += '<div class="bar"><input id="leaveSearch" placeholder="Tìm tên hoặc mã nhân viên..." value="' + esc(leaveQ) + '" oninput="filterRender(\'leaveSearch\',\'leaveQ\',\'leavePage\')">' +
    '<input type="month" style="width:auto;flex:none" value="' + esc(leaveMonth) + '" onchange="leaveMonth=this.value;leavePage=1;render()">' +
    (me.role==='employee'?'':'<select style="width:auto" onchange="leaveDept=this.value;leavePage=1;render()"><option value="">Tất cả phòng ban</option>'+depts.map(function(d){return '<option value="'+d.id+'"'+(String(d.id)===leaveDept?' selected':'')+'>'+esc(d.name)+'</option>'}).join('')+'</select>') +
    '<select style="width:auto" onchange="lvS=this.value;leavePage=1;render()"><option value="">Tất cả trạng thái</option>' +
    ['Chờ quản lý', 'Chờ HR', 'Đã duyệt', 'Từ chối', 'Đã hủy'].map(function (s) { return '<option' + (s === lvS ? ' selected' : '') + '>' + s + '</option>'; }).join('') + '</select>' +
    '<span class="sp"></span><button class="btn" onclick="lvNew()">+ Tạo đơn nghỉ</button></div>';
  window._types = types;
  var showWho = me.role !== 'employee';
  var filtered=list.filter(function(row){
    var query=leaveQ.trim().toLocaleLowerCase('vi');
    var matchesQuery=!query||[row.name,row.code].some(function(value){return String(value||'').toLocaleLowerCase('vi').indexOf(query)>=0});
    var matchesMonth=!leaveMonth||(row.from_date<=leaveMonth+'-31'&&row.to_date>=leaveMonth+'-01');
    return matchesQuery&&matchesMonth&&(!leaveDept||String(row.department_id)===leaveDept);
  });
  var page=pageData(filtered,leavePage,10);leavePage=page.page;
  h += '<div class="card tw"><table><tr>' + (showWho ? '<th>Nhân viên</th>' : '') + '<th>Loại</th><th>Thời gian</th><th>Số ngày</th><th>Lý do</th><th>Trạng thái</th><th></th></tr>' +
    page.items.map(function (r) {
      return '<tr>' + (showWho ? '<td><div class="who">' + avatar(r.name) + '<div><b>' + esc(r.name) + '</b><span class="mut">' + esc(r.department || '') + '</span></div></div></td>' : '') + '<td>' + esc(r.type) + '</td><td style="white-space:nowrap">' +
        dmy(r.from_date) + (r.to_date !== r.from_date ? ' → ' + dmy(r.to_date) : '') + '/' + r.from_date.slice(0, 4) + (r.half ? ' (nửa ngày)' : '') + '</td><td>' + r.days + '</td><td>' + esc(r.reason) +
        (r.manager_note ? '<div class="mut">Phản hồi: ' + esc(r.manager_note) + '</div>' : '') + '</td><td>' + stTag(r.status) + '</td><td style="white-space:nowrap">' +
        (r.can_decide ? '<button class="btn s" onclick="lvOk(' + r.id + ')">Duyệt</button> <button class="btn r s" onclick="lvNo(' + r.id + ')">Từ chối</button> ' : '') +
        (r.can_cancel ? '<button class="btn g s" onclick="lvCancel(' + r.id + ')">Hủy đơn</button>' : '') + '</td></tr>';
    }).join('') + (filtered.length ? '' : '<tr><td colspan="7" class="empty">Không tìm thấy đơn nghỉ phù hợp với bộ lọc.</td></tr>') + '</table>' + pageBar(page.page,page.count,page.total,'leave') + '</div>' +
    '<p class="mut">Luồng duyệt: Nhân viên gửi đơn → Quản lý phòng ban duyệt → HR xác nhận. Nghỉ phép năm chỉ tính ngày làm việc (không tính cuối tuần, ngày lễ).</p>';
  $('v').innerHTML = h;
}
function lvNew() {
  modal('Tạo đơn nghỉ', [['type_id', 'Loại nghỉ', 'select', window._types.map(function (t) { return [t.id, t.name + (t.paid ? '' : ' (không lương)')]; })], ['from_date', 'Từ ngày', 'date'], ['to_date', 'Đến ngày (bỏ trống nếu nghỉ 1 ngày)', 'date'],
    ['half', 'Hình thức', 'select', [['0', 'Cả ngày'], ['1', 'Nửa ngày (chỉ khi nghỉ 1 ngày)']]], ['reason', 'Lý do', 'area']], {}, async function (v) {
    await api('/leave', 'POST', { type_id: +v.type_id, from_date: v.from_date, to_date: v.to_date || v.from_date, half: v.half === '1', reason: v.reason });
  }, '', 'Gửi đơn');
}
async function lvOk(id) { try { await api('/leave/' + id + '/decide', 'PUT', { action: 'approve' }); toast('Đã chuyển đơn sang bước tiếp theo','success'); render(); } catch (e) { fail(e); } }
function lvNo(id) {
  modal('Từ chối đơn nghỉ', [['note', 'Lý do từ chối', 'area']], {}, async function (v) { await api('/leave/' + id + '/decide', 'PUT', { action: 'reject', note: v.note }); }, '', 'Từ chối');
}
function lvCancel(id) { modal('Hủy đơn nghỉ',[],{},async function(){await api('/leave/'+id+'/cancel','PUT')},'<p>Bạn có chắc muốn hủy đơn nghỉ này không?</p>','Hủy đơn'); }

/* ================= LƯƠNG ================= */
async function vPay() {
  var h = '';
  if (mng()) {
    h += '<div class="bar"><div class="seg"><button class="' + (payTab === 'periods' ? 'on' : '') + '" onclick="payTab=\'periods\';payOpen=null;render()">Kỳ lương</button>' +
      '<button class="' + (payTab === 'salary' ? 'on' : '') + '" onclick="payTab=\'salary\';render()">Thiết lập lương nhân viên</button></div></div>';
    if (payTab === 'salary') return paySalary(h);
  }
  var ps = await api('/payroll/periods');
  if (payOpen) return payDetail(h, ps);
  var advanceData = await api('/payroll/advances');
  if (mng()) {
    h += payAdvanceReview(advanceData.requests);
    h += '<div class="bar"><input type="month" id="np_m" value="' + thisMonth() + '" style="width:auto;flex:none"><button class="btn" onclick="payNew()">+ Tạo kỳ lương</button></div>';
    h += '<div class="card tw"><table><tr><th>Tháng</th><th>Trạng thái</th><th>Số phiếu</th><th>Tổng thu nhập</th><th>Tổng thực nhận</th><th></th></tr>' +
      ps.map(function (p) {
        var draft = p.status === 'Nháp';
        return '<tr><td><b>' + p.month + '</b></td><td>' + stTag(p.status) + '</td><td>' + p.headcount + '</td><td>' + fmt(p.total_gross) + '</td><td>' + fmt(p.total_net) + '</td><td style="white-space:nowrap">' +
          '<button class="btn g s" onclick="payOpen=' + p.id + ';render()">Xem</button> ' +
          (draft ? '<button class="btn s" onclick="payCalc(' + p.id + ')">Tính lương</button> <button class="btn s" onclick="payLock(' + p.id + ')">Chốt</button> <button class="btn r s" onclick="payDel(' + p.id + ')">Xóa</button> '
            : (me.role === 'admin' ? '<button class="btn r s" onclick="payUnlock(' + p.id + ')">Mở khóa</button> ' : '')) +
          '<button class="btn g s" onclick="payCsv(' + p.id + ',\'' + p.month + '\')">Xuất CSV</button></td></tr>';
      }).join('') + (ps.length ? '' : '<tr><td colspan="6" class="mut">Chưa có kỳ lương. Hãy thiết lập lương nhân viên, rồi tạo kỳ lương.</td></tr>') + '</table></div>' +
      '<p class="mut">Quy trình: Thiết lập lương → Tạo kỳ → Tính lương → kế toán kiểm tra → Chốt. Sau khi chốt, nhân viên mới xem được phiếu lương của mình. Cấu hình bảo hiểm, thuế ở tab Cấu hình.</p>';
  } else {
    h += payAdvanceSelf(advanceData);
    h += '<div class="card"><h2>Phiếu lương của tôi</h2>' + (ps.length ? ps.map(function (p) {
      return '<div class="li"><span>Tháng ' + p.month.slice(5) + '/' + p.month.slice(0, 4) + '</span><button class="btn g s" onclick="payOpen=' + p.id + ';render()">Xem phiếu</button></div>';
    }).join('') : '<p class="mut">Chưa có phiếu lương nào được chốt.</p>') + '</div>';
  }
  $('v').innerHTML = h;
}
function payAdvanceSelf(data) {
  var s = data.summary, requests = data.requests || [];
  var canRequest = s.configured && !s.locked && s.available > 0;
  return '<div class="card"><h2>Lương tạm tính đến hiện tại · ' + esc(s.month) + '</h2>' +
    (s.configured
      ? '<div class="kpis">' + kpi('Thu nhập tạm tính (trước thuế/BH)', fmt(s.accrued_gross), '', 'pay') +
        kpi('Ngày công được tính', s.credited_days + ' / ' + s.std_days, '', 'check') +
        kpi('Hạn mức ứng (50%)', fmt(s.advance_limit), '', 'logs') +
        kpi('Còn có thể ứng', fmt(s.available), '', 'doc') + '</div>'
      : '<p class="mut">Bạn chưa được thiết lập lương. Vui lòng liên hệ HR.</p>') +
    (s.locked ? '<p class="mut">Kỳ lương đã chốt nên không thể gửi yêu cầu ứng mới.</p>' : '') +
    (canRequest ? '<button class="btn" onclick="advanceNew(' + s.available + ')">+ Xin ứng lương</button>' : '') +
    '<p class="mut">Đây là số tạm tính theo công đã hoàn tất và phép có lương đã duyệt, chưa trừ thuế/BH; hạn mức ứng tối đa là 50%. Yêu cầu được HR duyệt mới được ghi nhận vào kỳ lương. Hệ thống không chuyển tiền thực tế.</p>' +
    '<h3>Yêu cầu ứng lương của tôi</h3><div class="tw"><table><tr><th>Kỳ</th><th>Số tiền</th><th>Lý do</th><th>Trạng thái</th><th>Phản hồi</th></tr>' +
    requests.map(function (r) {
      return '<tr><td>' + esc(r.month) + '</td><td>' + fmt(r.amount) + '</td><td>' + esc(r.note) + '</td><td>' + stTag(r.status) + '</td><td>' + esc(r.review_note || '') + '</td></tr>';
    }).join('') + (requests.length ? '' : '<tr><td colspan="5" class="mut">Chưa có yêu cầu ứng lương.</td></tr>') + '</table></div></div>';
}
function payAdvanceReview(requests) {
  return '<div class="card tw"><h2>Yêu cầu ứng lương</h2><table><tr><th>Nhân viên</th><th>Kỳ</th><th>Số tiền</th><th>Lý do</th><th>Trạng thái</th><th>Phản hồi</th><th></th></tr>' +
    requests.map(function (r) {
      return '<tr><td>' + esc(r.code + ' · ' + r.name) + '</td><td>' + esc(r.month) + '</td><td>' + fmt(r.amount) + '</td><td>' + esc(r.note) + '</td><td>' + stTag(r.status) + '</td><td>' + esc(r.review_note || '') + '</td><td>' +
        (r.status === 'Chờ duyệt' ? '<button class="btn s" onclick="advanceDecision(' + r.id + ',\'approve\')">Duyệt</button> <button class="btn r s" onclick="advanceDecision(' + r.id + ',\'reject\')">Từ chối</button>' : '') +
        '</td></tr>';
    }).join('') + (requests.length ? '' : '<tr><td colspan="7" class="mut">Chưa có yêu cầu ứng lương.</td></tr>') + '</table></div>' +
    '<p class="mut">Duyệt sẽ ghi khoản ứng vào kỳ Nháp; nếu kỳ đã được tính trước đó, hãy bấm “Tính lương” lại để cập nhật. Hệ thống không chuyển tiền thật.</p>';
}
function advanceNew(max) {
  modal('Xin ứng lương', [['amount', 'Số tiền (VND)', 'number'], ['note', 'Lý do', 'area']], {}, async function (value) {
    await api('/payroll/advances', 'POST', { amount: Number(value.amount), note: value.note });
  }, '<p class="mut">Số tiền tối đa hiện tại: <b>' + fmt(max) + ' đồng</b>. Yêu cầu cần HR duyệt và sẽ được trừ vào kỳ lương tháng này.</p>', 'Gửi yêu cầu');
}
function advanceDecision(id, action) {
  if (action === 'reject') {
    modal('Từ chối yêu cầu ứng lương', [['note', 'Lý do từ chối (không bắt buộc)', 'area']], {}, async function (value) {
      await api('/payroll/advances/' + id + '/decision', 'PUT', { action: action, note: value.note });
    }, '', 'Từ chối');
    return;
  }
  modal('Duyệt yêu cầu ứng lương', [], {}, async function () {
    await api('/payroll/advances/' + id + '/decision', 'PUT', { action: action });
  }, '<p>Khoản ứng sẽ được ghi nhận vào kỳ lương và trừ khi tính thực nhận cuối tháng. Hệ thống không thực hiện chuyển tiền.</p>', 'Duyệt ứng');
}
async function payDetail(h, ps) {
  var r = await api('/payroll/periods/' + payOpen + '/payslips');
  slips = r.payslips;
  payMonth = r.period.month;
  h += '<div class="bar"><button class="btn g s" onclick="payOpen=null;render()">← Quay lại</button><b style="align-self:center">Kỳ lương ' + r.period.month + '</b> ' + stTag(r.period.status) + '</div>';
  h += '<div class="card tw"><table><tr><th>Mã</th><th>Họ tên</th><th>Công</th><th>Tăng ca</th><th>Thưởng</th><th>Tổng thu nhập</th><th>Bảo hiểm</th><th>Thuế TNCN</th><th>Phạt + tạm ứng</th><th>Thực nhận</th><th></th></tr>' +
    slips.map(function (s, i) {
      return '<tr><td>' + esc(s.employee_code) + '</td><td>' + esc(s.employee_name) + '</td><td>' + s.paid_days + '/' + s.std_days + '</td><td>' + (s.overtime_hours ? s.overtime_hours + 'h · ' + fmt(s.overtime_pay) : '—') + '</td><td>' + (s.bonus ? fmt(s.bonus) : '') + '</td><td>' + fmt(s.gross) + '</td><td>' + fmt(s.insurance) + '</td><td>' + fmt(s.tax) + '</td><td>' + ((s.penalty + s.advance) ? fmt(s.penalty + s.advance) : '') + '</td><td><b>' + fmt(s.net) + '</b></td><td><button class="btn g s" onclick="slip(' + i + ')">Chi tiết</button></td></tr>';
    }).join('') + (slips.length ? '' : '<tr><td colspan="11" class="mut">' + (mng() ? 'Chưa có phiếu lương. Quay lại và bấm "Tính lương".' : 'Không có phiếu lương') + '</td></tr>') + '</table></div>';
  if (mng()) h += await payAdjCard(r.period);
  $('v').innerHTML = h;
}
var ADJ = { bonus: 'Thưởng', penalty: 'Phạt', advance: 'Tạm ứng' };
async function payAdjCard(p) {
  var adj = await api('/payroll/periods/' + p.id + '/adjustments'), draft = p.status === 'Nháp';
  return '<div class="card tw"><h2>Thưởng, phạt, tạm ứng</h2>' +
    (draft ? '<div class="bar"><button class="btn" onclick="adjNew(' + p.id + ')">+ Thêm khoản</button></div>' : '') +
    '<table><tr><th>Mã</th><th>Họ tên</th><th>Loại</th><th>Số tiền</th><th>Lý do / ghi chú</th><th>Người nhập</th><th></th></tr>' +
    adj.map(function (a) {
      return '<tr><td>' + esc(a.code) + '</td><td>' + esc(a.name) + '</td><td>' + ADJ[a.type] + '</td><td>' + fmt(a.amount) + '</td><td>' + esc(a.note) + '</td><td>' + esc(a.created_by) + '</td><td>' +
        (draft ? '<button class="btn r s" onclick="adjDel(' + p.id + ',' + a.id + ')">Xóa</button>' : '') + '</td></tr>';
    }).join('') + (adj.length ? '' : '<tr><td colspan="7" class="mut">Chưa có khoản nào.</td></tr>') + '</table>' +
    (draft ? '<p class="mut">Thưởng cộng vào thu nhập và chịu thuế TNCN. Phạt và tạm ứng trừ vào tiền thực nhận sau thuế. Thêm hoặc xóa xong, bấm "Tính lương" ở danh sách kỳ để cập nhật phiếu.</p>' : '') + '</div>';
}
async function adjNew(pid) {
  var emps = (await api('/employees')).filter(function (e) { return e.status !== 'Nghỉ việc'; });
  modal('Thêm khoản thưởng / phạt / tạm ứng', [
    ['employee_id', 'Nhân viên', 'select', emps.map(function (e) { return [e.id, e.code + ' – ' + e.name]; })],
    ['type', 'Loại', 'select', [['bonus', 'Thưởng'], ['penalty', 'Phạt'], ['advance', 'Tạm ứng']]],
    ['amount', 'Số tiền (VND)', 'number'], ['note', 'Lý do / ghi chú (bắt buộc với thưởng, phạt)']], {}, async function (v) {
    await api('/payroll/periods/' + pid + '/adjustments', 'POST', { employee_id: +v.employee_id, type: v.type, amount: +v.amount, note: v.note });
  });
}
async function adjDel(pid, id) { if (!confirm('Xóa khoản này?')) return; try { await api('/payroll/periods/' + pid + '/adjustments/' + id, 'DELETE'); render(); } catch (e) { fail(e); } }
function slip(i) {
  var s = slips[i], row = function (a, b, cls) { return '<tr' + (cls ? ' style="font-weight:700"' : '') + '><td>' + a + '</td><td style="text-align:right">' + b + '</td></tr>'; };
  var html = '<div class="mut">' + esc(s.employee_code) + ' · ' + esc(s.department || '') + '</div><table style="min-width:0;margin-top:8px">' +
    row('Ngày công chuẩn', s.std_days) + row('Ngày công đi làm', s.present_days) + row('Nghỉ phép có lương', s.paid_leave_days) + row('Nghỉ không lương', s.unpaid_leave_days) + row('Vắng', s.absent_days) +
    row('Lương cơ bản (hợp đồng)', fmt(s.base_salary)) + row('Phụ cấp (hợp đồng)', fmt(s.allowance)) +
    (s.overtime_hours ? row('Tăng ca (' + s.overtime_hours + ' giờ)', '+ ' + fmt(s.overtime_pay)) : '') +
    (s.bonus ? row('Thưởng', '+ ' + fmt(s.bonus)) : '') + row('Tổng thu nhập thực tế', fmt(s.gross), 1) +
    row('Bảo hiểm (BHXH + BHYT + BHTN)', '- ' + fmt(s.insurance)) + row('Người phụ thuộc', s.dependents) + row('Thu nhập tính thuế', fmt(s.taxable)) + row('Thuế TNCN', '- ' + fmt(s.tax)) + (s.penalty ? row('Phạt', '- ' + fmt(s.penalty)) : '') + (s.advance ? row('Tạm ứng', '- ' + fmt(s.advance)) : '') + row('Thực nhận', fmt(s.net), 1) + '</table>';
  html += '<button class="btn g s" onclick="printSlip(' + i + ')">In / lưu PDF</button>';
  modal('Phiếu lương – ' + esc(s.employee_name), [], {}, async function () { }, html, 'Đóng');
}
function printSlip(i) {
  var s = slips[i], w = window.open('', '_blank');
  if (!w) return fail(new Error('Trình duyệt đang chặn cửa sổ in. Hãy cho phép mở cửa sổ bật lên rồi thử lại.'));
  var rows = [
    ['Ngày công chuẩn', s.std_days], ['Ngày công đi làm', s.present_days],
    ['Nghỉ phép có lương', s.paid_leave_days], ['Nghỉ không lương', s.unpaid_leave_days],
    ['Vắng', s.absent_days], ['Lương cơ bản', fmt(s.base_salary)], ['Phụ cấp', fmt(s.allowance)],
  ];
  if (s.overtime_hours) rows.push(['Tăng ca (' + s.overtime_hours + ' giờ)', fmt(s.overtime_pay)]);
  if (s.bonus) rows.push(['Thưởng', fmt(s.bonus)]);
  rows.push(['Tổng thu nhập', fmt(s.gross)], ['Bảo hiểm', fmt(s.insurance)], ['Thu nhập tính thuế', fmt(s.taxable)],
    ['Thuế TNCN', fmt(s.tax)], ['Phạt', fmt(s.penalty)], ['Tạm ứng', fmt(s.advance)], ['Thực nhận', fmt(s.net)]);
  w.document.write('<!doctype html><html lang="vi"><meta charset="utf-8"><title>Phiếu lương</title><style>body{font:14px Arial,sans-serif;max-width:760px;margin:40px auto;color:#18342d}h1{font-size:24px}p{color:#5f716b}table{width:100%;border-collapse:collapse;margin:24px 0}td{padding:10px;border-bottom:1px solid #ddd}td:last-child{text-align:right}tr:last-child{font-weight:bold;font-size:17px}@media print{button{display:none}}</style><h1>Phiếu lương tháng ' + esc(payMonth) + '</h1><p>' + esc(s.employee_name) + ' · ' + esc(s.employee_code) + ' · ' + esc(s.department || '') + '</p><table>' +
    rows.map(function (row) { return '<tr><td>' + esc(row[0]) + '</td><td>' + esc(row[1]) + '</td></tr>'; }).join('') +
    '</table><button onclick="window.print()">In / lưu PDF</button></html>');
  w.document.close();
}
function payNew() {
  var m = $('np_m').value;
  if (!m) return;
  api('/payroll/periods', 'POST', { month: m }).then(function(){toast('Đã tạo kỳ lương','success');render()}).catch(fail);
}
async function payCalc(id) {
  try {
    var r = await api('/payroll/periods/' + id + '/calculate', 'POST');
    var html = '<p>Đã tính lương cho <b>' + r.count + '</b> nhân viên.</p>' + (r.warning ? '<div class="err">' + esc(r.warning) + '</div>' : '') +
      (r.negative && r.negative.length ? '<div class="err">Thực nhận bị âm (phạt + tạm ứng lớn hơn thu nhập): ' + esc(r.negative.join(', ')) + '. Hãy kiểm tra lại.</div>' : '') +
      (r.unapplied_adjustments ? '<div class="err">' + r.unapplied_adjustments + ' nhân viên có thưởng/phạt/tạm ứng nhưng không có phiếu lương (chưa thiết lập lương hoặc đã nghỉ việc), các khoản này chưa được áp dụng.</div>' : '') +
      (r.skipped.length ? '<p class="mut">Bỏ qua ' + r.skipped.length + ' người chưa thiết lập lương: ' + esc(r.skipped.slice(0, 8).join(', ')) + (r.skipped.length > 8 ? '...' : '') + '</p>' : '');
    modal('Kết quả tính lương', [], {}, async function () { }, html, 'Xong');
  } catch (e) { fail(e); }
}
function payLock(id) { modal('Chốt kỳ lương',[],{},async function(){await api('/payroll/periods/'+id+'/lock','POST')},'<p>Sau khi chốt, nhân viên có thể xem phiếu lương và dữ liệu trong kỳ sẽ bị khóa.</p>','Chốt kỳ'); }
function payUnlock(id) { modal('Mở khóa kỳ lương',[],{},async function(){await api('/payroll/periods/'+id+'/unlock','POST')},'<p>Nhân viên sẽ không xem được phiếu cho đến khi kỳ lương được chốt lại.</p>','Mở khóa'); }
function payDel(id) { modal('Xóa kỳ lương nháp',[],{},async function(){await api('/payroll/periods/'+id,'DELETE')},'<p>Thao tác này sẽ xóa kỳ lương nháp. Bạn có chắc muốn tiếp tục?</p>','Xóa kỳ'); }
async function payCsv(id, month) {
  try {
    var r = await fetch('/api/payroll/periods/' + id + '/export', { headers: { Authorization: 'Bearer ' + TOKEN } });
    if (!r.ok) throw new Error((await r.json().catch(function () { return {}; })).error || 'Không xuất được file');
    var url = URL.createObjectURL(await r.blob()), a = document.createElement('a');
    a.href = url; a.download = 'bang-luong-' + month + '.csv'; document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
  } catch (e) { fail(e); }
}
async function paySalary(h) {
  var l = await api('/payroll/salary');
  window._sal = l;
  h += '<div class="card tw"><table><tr><th>Mã</th><th>Họ tên</th><th>Lương cơ bản</th><th>Phụ cấp</th><th>NPT</th><th>Đóng BH</th><th>Trạng thái</th><th></th></tr>' +
    l.map(function (x, i) {
      return '<tr><td class="mut">' + esc(x.code) + '</td><td><div class="who">' + avatar(x.name) + '<b>' + esc(x.name) + '</b></div></td><td>' + fmt(x.base_salary) + '</td><td>' + fmt(x.allowance) + '</td><td>' + x.dependents + '</td><td>' + (x.insured ? 'Có' : 'Không') + '</td><td>' +
        (x.configured ? '<span class="tag t-ok">Đã thiết lập</span>' : '<span class="tag t-wa">Chưa có</span>') + '</td><td><button class="btn g s" onclick="salEdit(' + i + ')">Sửa</button></td></tr>';
    }).join('') + '</table></div><p class="mut">Nhân viên chưa thiết lập lương sẽ bị bỏ qua khi tính lương. NPT = số người phụ thuộc đã đăng ký giảm trừ.</p>';
  $('v').innerHTML = h;
}
function salEdit(i) {
  var x = window._sal[i];
  modal('Thiết lập lương – ' + esc(x.name), [['base_salary', 'Lương cơ bản (VND/tháng)', 'number'], ['allowance', 'Tổng phụ cấp (VND/tháng)', 'number'], ['exempt_allowance', 'Trong đó phụ cấp miễn thuế (ăn trưa, điện thoại... theo quy định)', 'number'],
    ['dependents', 'Số người phụ thuộc', 'number'], ['insured', 'Đóng bảo hiểm bắt buộc', 'select', [['1', 'Có'], ['0', 'Không (ví dụ thử việc, hợp đồng dưới 1 tháng)']]],
    ['insured_salary', 'Mức lương đóng BH (để 0 = bằng lương cơ bản)', 'number']], { base_salary: x.base_salary, allowance: x.allowance, exempt_allowance: x.exempt_allowance, dependents: x.dependents, insured: x.insured ? '1' : '0', insured_salary: x.insured_salary }, async function (v) {
    await api('/payroll/salary/' + x.employee_id, 'PUT', { base_salary: +v.base_salary || 0, allowance: +v.allowance || 0, exempt_allowance: +v.exempt_allowance || 0, dependents: +v.dependents || 0, insured: v.insured === '1', insured_salary: +v.insured_salary || 0 });
  });
}

/* ================= CẤU HÌNH ================= */
var CFG = [
  ['Chấm công & nghỉ phép', [['work_start', 'Giờ bắt đầu làm việc (sau giờ này tính đi muộn)', 'time'], ['work_saturday', 'Thứ Bảy', 'select', [['0', 'Nghỉ'], ['1', 'Làm cả ngày']]], ['annual_leave_days', 'Số ngày phép năm', 'number'], ['office_ip_mode', 'Kiểm tra IP khi chấm công', 'select', [['off', 'Tắt'], ['warn', 'Cảnh báo nhưng vẫn cho chấm'], ['block', 'Chặn ngoài mạng văn phòng']]]]],
  ['Tăng ca', [['overtime_rate', 'Hệ số tính tăng ca (mức mẫu, cần kiểm tra chính sách công ty)', 'number']]],
  ['Bảo hiểm & thuế TNCN', [['bhxh_rate', 'BHXH người lao động đóng (%)', 'number'], ['bhyt_rate', 'BHYT người lao động đóng (%)', 'number'], ['bhtn_rate', 'BHTN người lao động đóng (%)', 'number'],
    ['cap_bhxh', 'Trần lương đóng BHXH, BHYT (VND)', 'number'], ['cap_bhtn', 'Trần lương đóng BHTN (VND)', 'number'], ['personal_deduction', 'Giảm trừ bản thân (VND/tháng)', 'number'], ['dependent_deduction', 'Giảm trừ mỗi người phụ thuộc (VND/tháng)', 'number'],
    ['tax_brackets', 'Biểu thuế lũy tiến: "thu nhập tính thuế đến mức:thuế suất %", cách nhau dấu ;, bậc cuối dùng *', 'text']]],
];
async function vCfg() {
  var attendanceMode = await api('/attendance-mode').catch(function () { return { mode: 'face_required', reason: '', until: null }; });
  var st = await api('/settings'), yr = new Date().getFullYear(), hol = await api('/holidays?year=' + yr), nets = await api('/office-networks'), myIp = await api('/my-ip'), h = '';
  CFG.forEach(function (sec) {
    h += '<div class="card"><h2>' + sec[0] + '</h2>';
    sec[1].forEach(function (f) {
      h += '<label>' + f[1] + '</label>' + (f[2] === 'select'
        ? '<select id="c_' + f[0] + '">' + f[3].map(function (o) { return '<option value="' + o[0] + '"' + (st[f[0]] === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select>'
        : '<input id="c_' + f[0] + '" type="' + f[2] + '" value="' + esc(st[f[0]]) + '">');
    });
    h += '</div>';
  });
  h += '<div id="cfgmsg"></div><button class="btn" onclick="cfgSave()">Lưu cấu hình</button>' +
    '<p class="mut">Các mức mặc định theo quy định hiệu lực từ 01/7/2026 (giảm trừ 15,5 triệu / 6,2 triệu, biểu thuế 5 bậc, trần BHXH 50,6 triệu). Kế toán cần kiểm tra lại mỗi khi luật hoặc lương cơ sở thay đổi. Trần BHTN đang để theo lương tối thiểu vùng I, hãy sửa nếu công ty ở vùng khác.</p>' +
    '<div class="card" style="margin-top:16px"><h2>Ngày lễ năm ' + yr + '</h2>' + hol.map(function (x) {
      return '<div class="li"><span>' + dmy(x.date) + '/' + x.date.slice(0, 4) + ' – ' + esc(x.name) + '</span><button class="btn r s" onclick="holDel(\'' + x.date + '\')">Xóa</button></div>';
    }).join('') + (hol.length ? '' : '<p class="mut">Chưa nhập ngày lễ nào. Ngày lễ không tính vào công chuẩn và không bị tính vắng.</p>') +
    '<div class="bar" style="margin:10px 0 0"><input type="date" id="h_d" style="flex:none;width:auto"><input id="h_n" placeholder="Tên ngày lễ"><button class="btn" onclick="holAdd()">Thêm</button></div></div>';
  h += '<div class="card" style="margin-top:16px"><h2>Mạng văn phòng</h2><p class="mut">IP hiện tại: <strong>' + esc(myIp.ip || 'không xác định') + '</strong>. Chỉ bật Chặn sau khi khai báo đúng mạng.</p>' +
    '<div class="bar" style="margin:10px 0"><input id="netName" placeholder="Tên mạng, ví dụ: Văn phòng chính"><input id="netCidr" placeholder="CIDR, ví dụ: 192.168.1.0/24"><button class="btn" onclick="netAdd()">Thêm mạng</button><button class="btn g" onclick="netAddCurrent()">Thêm IP hiện tại</button></div>' +
    (nets.length ? nets.map(function (n) { return '<div class="li"><span><strong>' + esc(n.name) + '</strong> · ' + esc(n.cidr) + (Number(n.enabled) ? '' : ' · đang tắt') + '</span><button class="btn r s" onclick="netDel(' + n.id + ')">Xóa</button></div>'; }).join('') : '<p class="mut">Chưa có mạng nào được khai báo.</p>') + '</div>';
  h += '<div class="card" style="margin-top:16px"><h2>Chế độ chấm công</h2><p class="mut">Hiện tại: <strong>' + (attendanceMode.mode === 'emergency' ? 'Khẩn cấp' : 'Bắt buộc khuôn mặt') + '</strong>' + (attendanceMode.until ? ' · đến ' + esc(new Date(attendanceMode.until).toLocaleString()) : '') + '</p>' + (me.role === 'admin' ? '<div class="bar"><input id="emergencyReason" placeholder="Lý do khẩn cấp"><input id="emergencyUntil" type="datetime-local"><button class="btn acc" onclick="enableEmergency()">Bật khẩn cấp</button><button class="btn r" onclick="disableEmergency()">Tắt khẩn cấp</button></div>' : '<p class="mut">Chỉ Admin được bật hoặc tắt chế độ khẩn cấp.</p>') + '</div>';
  $('v').innerHTML = h;
}
async function enableEmergency() {
  var reason = $('emergencyReason').value.trim(), until = $('emergencyUntil').value;
  if (!until) { toast('Hãy chọn thời hạn khẩn cấp', 'error'); return; }
  try { await api('/attendance-mode', 'PUT', { mode: 'emergency', reason: reason, until: new Date(until).toISOString() }); toast('Đã bật chế độ chấm công khẩn cấp', 'success'); render(); } catch (e) { fail(e); }
}
async function disableEmergency() {
  try { await api('/attendance-mode', 'PUT', { mode: 'face_required' }); toast('Đã tắt chế độ khẩn cấp', 'success'); render(); } catch (e) { fail(e); }
}
async function cfgSave() {
  var o = {};
  CFG.forEach(function (sec) { sec[1].forEach(function (f) { o[f[0]] = $('c_' + f[0]).value; }); });
  try { await api('/settings', 'PUT', o); $('cfgmsg').innerHTML = '<div class="okm">Đã lưu cấu hình</div>'; toast('Đã lưu cấu hình','success'); }
  catch (e) { if (e.message !== '401') $('cfgmsg').innerHTML = '<div class="err">' + esc(e.message) + '</div>'; }
}
async function holAdd() {
  try { await api('/holidays', 'POST', { date: $('h_d').value, name: $('h_n').value }); render(); } catch (e) { fail(e); }
}
async function holDel(d) { try { await api('/holidays/' + d, 'DELETE'); render(); } catch (e) { fail(e); } }
async function netAdd() { try { await api('/office-networks', 'POST', { name: $('netName').value, cidr: $('netCidr').value }); toast('Đã thêm mạng văn phòng','success'); render(); } catch (e) { fail(e); } }
async function netAddCurrent() { try { await api('/office-networks/current', 'POST', { name: $('netName').value }); toast('Đã thêm IP hiện tại','success'); render(); } catch (e) { fail(e); } }
async function netDel(id) { if (!confirm('Xóa mạng văn phòng này?')) return; try { await api('/office-networks/' + id, 'DELETE'); render(); } catch (e) { fail(e); } }

/* ================= TĂNG CA ================= */
async function vOvertime() {
  var list = await api('/overtime');
  var h = '<div class="bar"><input id="otSearch" placeholder="Tìm tên hoặc mã nhân viên..." value="' + esc(otQ) + '" oninput="filterRender(\'otSearch\',\'otQ\',\'otPage\')">' +
    '<input type="month" style="width:auto;flex:none" value="' + esc(otMonth) + '" onchange="otMonth=this.value;otPage=1;render()">' +
    (me.role==='employee'?'':'<select style="width:auto" onchange="otDept=this.value;otPage=1;render()"><option value="">Tất cả phòng ban</option>'+depts.map(function(d){return '<option value="'+d.id+'"'+(String(d.id)===otDept?' selected':'')+'>'+esc(d.name)+'</option>'}).join('')+'</select>') +
    '<span class="sp"></span><button class="btn" onclick="otNew()">+ Gửi đề nghị tăng ca</button></div>';
  var filtered=list.filter(function(row){
    var query=otQ.trim().toLocaleLowerCase('vi');
    return (!query||[row.name,row.code].some(function(value){return String(value||'').toLocaleLowerCase('vi').indexOf(query)>=0}))
      &&(!otMonth||row.date.indexOf(otMonth+'-')===0)&&(!otDept||String(row.department_id)===otDept);
  });
  var page=pageData(filtered,otPage,10);otPage=page.page;
  h +=
    '<div class="card tw"><table><tr>' + (me.role === 'employee' ? '' : '<th>Nhân viên</th>') +
    '<th>Ngày</th><th>Số giờ</th><th>Lý do</th><th>Trạng thái</th><th>Phản hồi</th><th></th></tr>' +
    page.items.map(function (row) {
      return '<tr>' + (me.role === 'employee' ? '' : '<td><div class="who">' + avatar(row.name) + '<div><b>' + esc(row.name) + '</b><span class="mut">' + esc(row.department || '') + '</span></div></div></td>') +
        '<td>' + dmy(row.date) + '/' + row.date.slice(0, 4) + '</td><td>' + row.hours + ' giờ</td><td>' + esc(row.reason) + '</td><td>' + stTag(row.status) +
        '</td><td>' + esc(row.manager_note || '') + (row.decided_by ? '<div class="mut">' + esc(row.decided_by) + '</div>' : '') + '</td><td style="white-space:nowrap">' +
        (row.can_decide ? '<button class="btn s" onclick="otDecide(' + row.id + ',\'approve\')">Duyệt</button> <button class="btn r s" onclick="otDecide(' + row.id + ',\'reject\')">Từ chối</button>' : '') +
        (row.can_cancel ? '<button class="btn g s" onclick="otCancel(' + row.id + ')">Hủy</button>' : '') + '</td></tr>';
    }).join('') + (filtered.length ? '' : '<tr><td colspan="7" class="empty">Không tìm thấy đề nghị tăng ca phù hợp với bộ lọc.</td></tr>') +
    '</table>' + pageBar(page.page,page.count,page.total,'overtime') + '</div><p class="mut">Quy trình: nhân viên gửi đề nghị → quản lý phòng ban duyệt → HR xác nhận. Chỉ giờ đã được HR duyệt mới được đưa vào kỳ lương.</p>';
  $('v').innerHTML = h;
}
function otNew() {
  modal('Đề nghị tăng ca', [['date', 'Ngày tăng ca', 'date'], ['hours', 'Số giờ (0,5–12)', 'number'], ['reason', 'Lý do', 'area']], { date: thisMonth() + '-' + ('0' + new Date().getDate()).slice(-2), hours: 1 }, async function (value) {
    await api('/overtime', 'POST', { date: value.date, hours: Number(value.hours), reason: value.reason });
  }, '<p class="mut">Đề nghị sẽ cần quản lý và HR xác nhận trước khi được tính lương.</p>', 'Gửi đề nghị');
}
async function otDecide(id, action) {
  if(action==='reject'){
    modal('Từ chối đề nghị tăng ca',[['note','Lý do từ chối (không bắt buộc)','area']],{},async function(value){await api('/overtime/'+id+'/decide','PUT',{action:action,note:value.note})},'','Từ chối');
    return;
  }
  try { await api('/overtime/' + id + '/decide', 'PUT', { action: action, note: '' }); toast('Đã chuyển đề nghị sang bước tiếp theo','success'); render(); } catch (e) { fail(e); }
}
function otCancel(id) { modal('Hủy đề nghị tăng ca',[],{},async function(){await api('/overtime/'+id+'/cancel','PUT')},'<p>Bạn có chắc muốn hủy đề nghị tăng ca này không?</p>','Hủy đề nghị'); }

/* ================= BÁO CÁO ================= */
var reportMonth = thisMonth(), reportDept = '', alertMonth = thisMonth();
async function vReports() {
  var h = '<div class="bar"><input type="month" value="' + reportMonth + '" style="width:auto;flex:none" onchange="if(this.value){reportMonth=this.value;render()}">' +
    '<select style="width:auto" onchange="reportDept=this.value;render()"><option value="">Tất cả phòng ban</option>' +
    depts.map(function (dept) { return '<option value="' + dept.id + '"' + (String(dept.id) === reportDept ? ' selected' : '') + '>' + esc(dept.name) + '</option>'; }).join('') +
    '</select><span class="sp"></span><button class="btn g" onclick="reportCsv()">Xuất CSV</button></div>';
  var report = await api('/reports?month=' + encodeURIComponent(reportMonth) + '&department_id=' + encodeURIComponent(reportDept));
  h += '<div class="kpis">' + kpi('Nhân sự đang làm', report.headcount, 'theo bộ lọc','people') +
    kpi('Đi làm', report.attendance.present, 'ngày công trong tháng','check') +
    kpi('Vắng', report.attendance.absent, 'ngày công','doc') +
    kpi('Đi muộn', report.attendance.late, 'lượt','clock') +
    kpi('Thiếu check-out', report.attendance.missing_checkout, 'lượt cần rà soát','hourglass') +
    kpi('Tăng ca đã duyệt', report.overtime.hours, report.overtime.requests + ' đề nghị','clock') + '</div>';
  h += '<div class="grid"><div class="card"><h2>Nhân sự theo phòng ban</h2>' +
    (report.by_department.length ? bars(report.by_department.map(function (row) { return { n: row.name, v: row.count }; })) : '<p class="mut">Chưa có dữ liệu.</p>') +
    '</div><div class="card"><h2>Nhân sự theo trạng thái</h2>' +
    (report.by_status.length ? bars(report.by_status.map(function (row) { return { n: row.name, v: row.count }; })) : '<p class="mut">Chưa có dữ liệu.</p>') + '</div></div>';
  h += '<div class="card tw"><h2>Đơn nghỉ giao với tháng ' + reportMonth + '</h2><table><tr><th>Trạng thái</th><th>Số đơn</th><th>Số ngày</th></tr>' +
    report.leave.map(function (row) { return '<tr><td>' + stTag(row.status) + '</td><td>' + row.requests + '</td><td>' + row.days + '</td></tr>'; }).join('') +
    (report.leave.length ? '' : '<tr><td colspan="3" class="empty">Không có đơn nghỉ trong khoảng thời gian này.</td></tr>') + '</table></div>';
  if (report.payroll.length) {
    h += '<div class="card tw"><h2>Chi phí lương đã chốt</h2><table><tr><th>Phòng ban</th><th>Số phiếu</th><th>Tổng thu nhập</th><th>Thực nhận</th></tr>' +
      report.payroll.map(function (row) { return '<tr><td>' + esc(row.department || 'Chưa phân bổ') + '</td><td>' + row.headcount + '</td><td>' + fmt(row.gross) + '</td><td><b>' + fmt(row.net) + '</b></td></tr>'; }).join('') +
      '</table></div>';
  }
  $('v').innerHTML = h;
}
async function reportCsv() {
  try {
    var url = '/api/reports/export?month=' + encodeURIComponent(reportMonth) + '&department_id=' + encodeURIComponent(reportDept);
    var response = await fetch(url, { headers: { Authorization: 'Bearer ' + TOKEN } });
    if (!response.ok) throw new Error((await response.json().catch(function () { return {}; })).error || 'Không xuất được báo cáo');
    var link = document.createElement('a'), blob = URL.createObjectURL(await response.blob());
    link.href = blob; link.download = 'bao-cao-hr-' + reportMonth + '.csv'; document.body.appendChild(link); link.click(); link.remove(); URL.revokeObjectURL(blob);
  } catch (error) { fail(error); }
}

/* ================= TRUNG TÂM CẢNH BÁO ================= */
async function vAlerts() {
  var result = await api('/alerts?month=' + encodeURIComponent(alertMonth));
  // The API uses critical/warning/info; keep the display aligned with it.
  result.summary = result.summary || {};
  result.summary.high = result.summary.critical ?? result.summary.high ?? 0;
  result.summary.medium = result.summary.warning ?? result.summary.medium ?? 0;
  var emergencyRecords = await api('/attendance/emergency-records?month=' + encodeURIComponent(alertMonth)).catch(function () { return []; });
  var h = '<div class="bar"><input type="month" value="' + alertMonth + '" style="width:auto;flex:none" onchange="if(this.value){alertMonth=this.value;render()}"><span class="sp"></span><button class="btn g" onclick="render()">Làm mới</button></div>';
  h += '<div class="kpis">' + kpi('Tổng cảnh báo', result.summary.total, 'tháng ' + result.month, 'doc') + kpi('Mức nghiêm trọng', result.summary.high, 'cần xử lý trước khi chốt','check') + kpi('Cảnh báo vừa', result.summary.medium, 'cần rà soát','clock') + kpi('Có thể chốt lương', result.can_lock ? 'Có' : 'Chưa', result.period ? result.period.status : 'Chưa tạo kỳ', 'pay') + '</div>';
  h += '<div class="card"><h2>Kiểm tra trước khi chốt kỳ lương</h2><p class="mut">Ngưỡng: đi muộn từ ' + result.thresholds.late + ' lần, vắng từ ' + result.thresholds.absence + ' ngày, tăng ca trên ' + result.thresholds.overtime_hours + ' giờ.</p>';
  if (!result.alerts.length) h += '<div class="okm">Không phát hiện cảnh báo trong tháng này.</div>';
  else h += '<div class="tw"><table><tr><th>Mức độ</th><th>Loại</th><th>Nhân viên</th><th>Nội dung</th><th>Trạng thái</th></tr>' + result.alerts.map(function (a) {
    var label = a.severity === 'high' ? 'Nghiêm trọng' : 'Rà soát';
    return '<tr><td><span class="tag ' + (a.severity === 'high' ? 't-bad' : 't-wa') + '">' + label + '</span></td><td>' + esc(a.type) + '</td><td>' + esc(a.employee_code || '-') + (a.employee_name ? ' · ' + esc(a.employee_name) : '') + '</td><td>' + esc(a.message) + '</td><td>' + (a.status === 'resolved' ? '<span class="tag t-ok">Đã xử lý</span>' : '<button class="btn g s" onclick="alertResolve(\'' + encodeURIComponent(a.id) + '\')">Đánh dấu xử lý</button>') + '</td></tr>';
  }).join('') + '</table></div>';
  h += '</div>';
  if (emergencyRecords.length) {
    h += '<div class="card"><h2>Rà soát chấm công khẩn cấp</h2><p class="mut">Các bản ghi này được tạo bằng chế độ khẩn cấp và cần HR/Admin kiểm tra từng bản ghi.</p>';
    h += emergencyRecords.map(function (row) {
      return '<div class="li"><span><b>' + esc(row.employee_id) + ' · ' + esc(row.date) + '</b><small class="mut">' + esc(row.check_in || '') + (row.check_out ? ' → ' + esc(row.check_out) : '') + ' · ' + esc(row.review_status || 'pending') + '</small></span>' + (row.review_status === 'reviewed' ? '<span class="tag t-ok">Đã rà soát</span>' : '<button class="btn g s" onclick="reviewEmergency(' + row.id + ')">Rà soát</button>') + '</div>';
    }).join('') + '</div>';
  }
  $('v').innerHTML = h;
}
async function alertResolve(id) { try { await api('/alerts/' + id + '/resolve', 'PUT', { resolved: true }); render(); } catch (e) { fail(e); } }
function reviewEmergency(id) { modal('Rà soát bản ghi chấm công khẩn cấp', [['note', 'Ghi chú rà soát', 'area']], {}, async function (v) { await api('/attendance/emergency-records/' + id + '/review', 'PUT', { note: v.note }); }, '<p class="mut">Bắt buộc ghi nhận kết quả kiểm tra.</p>', 'Lưu rà soát'); }

/* ================= THÔNG BÁO ================= */
async function vNotifications() {
  var result = await api('/notifications');
  $('v').innerHTML = '<div class="bar"><span class="mut">' + result.unread + ' thông báo chưa đọc</span><span class="sp"></span>' +
    (result.unread ? '<button class="btn g s" onclick="notifyReadAll()">Đánh dấu đã đọc tất cả</button>' : '') + '</div>' +
    '<div class="card">' + result.notifications.map(function (note) {
      return '<div class="li notification' + (note.read_at ? '' : ' unread') + '"><span><b>' + esc(note.title) + '</b><small class="mut">' + esc(note.message) + ' · ' + esc(note.created_at) + '</small></span>' +
        (note.read_at ? '' : '<button class="btn g s" onclick="notifyOpen(' + note.id + ',\'' + esc(note.href).replace(/'/g, '&#39;') + '\')">Xem</button>') + '</div>';
    }).join('') + (result.notifications.length ? '' : '<p class="empty">Bạn chưa có thông báo nào.</p>') + '</div>';
}
async function notifyOpen(id, href) {
  try {
    await api('/notifications/' + id + '/read', 'PUT');
    var view = { '/leave': 'leave', '/overtime': 'overtime', '/pay': 'pay' }[href];
    if (view) return go(view);
    render();
  } catch (error) { fail(error); }
}
async function notifyReadAll() {
  try { await api('/notifications/read-all', 'PUT'); render(); } catch (error) { fail(error); }
}

/* ================= HỒ SƠ - LỊCH SỬ ================= */
async function showHistory(employeeId) {
  try {
    var rows = await api('/history?employee_id=' + encodeURIComponent(employeeId));
    var html = '<div class="history-list">' + rows.map(function (row) {
      var changes = row.changes;
      var details = Object.keys(changes).map(function (field) {
        var value = changes[field];
        if (value && typeof value === 'object' && ('old' in value || 'new' in value)) {
          return '<tr><td>' + esc(field) + '</td><td>' + esc(value.old == null ? '—' : value.old) + '</td><td>' + esc(value.new == null ? '—' : value.new) + '</td></tr>';
        }
        return '<tr><td>' + esc(field) + '</td><td colspan="2">' + esc(JSON.stringify(value)) + '</td></tr>';
      }).join('');
      return '<div class="li"><span><b>' + (row.entity === 'salary' ? 'Thay đổi lương' : 'Hồ sơ nhân viên') + '</b><small class="mut">' +
        esc(row.created_at) + ' · ' + esc(row.actor_email) + '</small><table style="min-width:0;margin-top:8px"><tr><th>Nội dung</th><th>Trước</th><th>Sau</th></tr>' +
        details + '</table></span></div>';
    }).join('') + (rows.length ? '' : '<p class="empty">Chưa có thay đổi nào được ghi nhận.</p>') + '</div>';
    modal('Lịch sử · ' + esc(rows[0] ? rows[0].employee_name : 'Hồ sơ nhân viên'), [], {}, async function () {}, html, 'Đóng');
  } catch (error) { fail(error); }
}

/* ================= LUỒNG ĐĂNG KÝ KHUÔN MẶT CÓ HR DUYỆT ================= */
function faceStatusText(status, open, requiresReenrollment) {
  if (requiresReenrollment) return 'Cần đăng ký lại theo quy trình mới';
  if (status === 'approved' && open) return 'Đã duyệt · đã được HR mở quyền đăng ký lại';
  return ({ pending: 'Chờ HR duyệt', approved: 'Đã duyệt', rejected: 'Bị từ chối', re_enroll_pending: 'Chờ HR duyệt yêu cầu đăng ký lại', not_registered: 'Chưa đăng ký' }[status] || 'Chưa đăng ký');
}
function faceReviewStatusText(face) {
  if (face.status === 're_enroll_pending' && face.has_pending_image) return 'Chờ HR duyệt mẫu khuôn mặt mới';
  return faceStatusText(face.status, false, false);
}
function kioskCaptureSample() {
  var video = $('kioskVideo');
  if (kioskActionName !== 'enroll') return toast('Hãy mở camera đăng ký trước khi chụp mẫu.', 'error');
  if (!kioskReady || !video || !video.videoWidth) return toast('Hãy mở camera trước khi chụp.', 'error');
  if (kioskCapturingFrames) return toast('Đang chụp ảnh, vui lòng đợi.', 'error');
  if (kioskEnrollFrames.length) return toast('Đã chụp đủ 3 ảnh. Gửi hồ sơ hoặc mở lại camera để chụp lại.', 'error');
  try {
    kioskCapturingFrames = true;
    kioskEnrollFrames = [];
    var session = kioskSession;
    var capture = async function () {
      for (var index = 0; index < 3; index += 1) {
        if (session !== kioskSession || !kioskStream || kioskActionName !== 'enroll') throw new Error('Phiên camera đã kết thúc. Hãy thử lại.');
        kioskEnrollFrames.push(kioskCaptureJpeg(video));
        if (index < 2) await new Promise(function (resolve) { setTimeout(resolve, 300); });
      }
    };
    capture().then(function () {
      kioskCapturingFrames = false;
      var counter = $('kioskSampleCount'); if (counter) counter.textContent = kioskEnrollFrames.length;
      kioskSetStatus('Đã chụp đủ 3 ảnh. Hệ thống sẽ kiểm tra khuôn mặt trước khi gửi HR.', true);
    }).catch(function (error) {
      kioskCapturingFrames = false;
      kioskEnrollFrames = [];
      kioskSetStatus(error.message, false);
    });
  } catch (error) {
    kioskCapturingFrames = false;
    kioskEnrollFrames = [];
    kioskSetStatus(error.message, false);
  }
}
async function kioskEnroll() {
  var consent = $('kioskConsent');
  if (!consent || !consent.checked) return toast('Bạn cần đồng ý nội dung xử lý dữ liệu trước khi đăng ký.', 'error');
  if (kioskActionName !== 'enroll' || kioskEnrollFrames.length !== 3) return toast('Hãy mở camera đăng ký và chụp đúng 3 ảnh.', 'error');
  try {
    await api('/kiosk/enroll', 'POST', { consent: true, frames: kioskEnrollFrames });
    toast('Đã gửi hồ sơ. Vui lòng chờ HR duyệt.', 'success'); kioskStop(); kioskEnrollFrames = []; render();
  } catch (e) { fail(e); }
}
async function kioskDecision(employeeId, status) {
  var reason = '';
  if (status === 'rejected') { reason = prompt('Nhập lý do từ chối bắt buộc:') || ''; if (!reason.trim()) return toast('Phải nhập lý do từ chối.', 'error'); }
  try { await api('/kiosk/faces/' + employeeId, 'PUT', { status: status, reason: reason }); toast(status === 'approved' ? 'Đã duyệt khuôn mặt.' : 'Đã từ chối khuôn mặt.', 'success'); render(); } catch (e) { fail(e); }
}
async function kioskReopen(employeeId) {
  try { await api('/kiosk/faces/' + employeeId, 'PUT', { status: 'reopen' }); toast('Đã mở quyền chụp lại cho nhân viên.', 'success'); render(); } catch (e) { fail(e); }
}
function kioskRequestReEnroll(employeeId) {
  modal('Yêu cầu đăng ký lại khuôn mặt', [['reason', 'Lý do bắt buộc', 'area']], {}, async function (value) {
    if (!String(value.reason || '').trim()) throw new Error('Lý do đăng ký lại là bắt buộc');
    await api('/kiosk/faces/' + employeeId + '/re-enroll-request', 'POST', { reason: value.reason });
  }, '<p class="mut">Sau khi gửi yêu cầu, HR/Admin cần mở đăng ký lại và duyệt mẫu mới trước khi bạn dùng Kiosk.</p>', 'Gửi yêu cầu');
}
async function kioskReviewImage(employeeId) {
  try { var result = await api('/kiosk/faces/' + employeeId + '/image'); modal('Ảnh đối chiếu HR', [], {}, async function () {}, '<img src="' + esc(result.data_url) + '" alt="Ảnh khuôn mặt chờ duyệt" style="max-width:100%;max-height:420px;border-radius:12px">', 'Đóng'); } catch (e) { fail(e); }
}
async function vKiosk() {
  kioskStop(); kioskEnrollFrames = [];
  var faceState = await api('/kiosk/face');
  var reviewFaces = mng() ? await api('/kiosk/faces') : [];
  var attendanceState = await api('/attendance/today');
  var statusText = faceStatusText(faceState.status, faceState.reenroll_allowed, faceState.requires_reenrollment);
  var captureAllowed = faceState.status === 'not_registered' || faceState.status === 'rejected' || faceState.reenroll_allowed;
  var punchAction = '';
  var attendanceMessage = '';
  if (!attendanceState.employee) {
    attendanceMessage = 'Tài khoản chưa có hồ sơ nhân viên để chấm công.';
  } else if (!attendanceState.check_in) {
    punchAction = 'check-in';
    attendanceMessage = 'Chưa check-in hôm nay.';
  } else if (!attendanceState.check_out) {
    punchAction = 'check-out';
    attendanceMessage = 'Đã check-in lúc ' + attendanceState.check_in + '. Có thể check-out.';
  } else {
    attendanceMessage = 'Đã check-in lúc ' + attendanceState.check_in + ' và check-out lúc ' + attendanceState.check_out + ' hôm nay.';
  }
  var punchControls = punchAction
    ? '<div class="bar" style="margin-top:18px"><button class="btn' + (punchAction === 'check-out' ? ' g' : '') + '" onclick="kioskStart(\'' + punchAction + '\')">' +
      (punchAction === 'check-in' ? 'Check-in' : 'Check-out') + '</button></div><button class="btn acc" onclick="kioskPunch()" style="width:100%;margin-top:8px">Xác minh & chấm công</button>'
    : '';
  var h = '<div class="card"><h2>Đăng ký khuôn mặt & chấm công</h2><p class="mut">Bạn chỉ cần chụp 3 ảnh rõ mặt trong một lần đăng ký. Hệ thống dùng khuôn mặt để xác minh, không dựa vào quần áo hoặc phông nền. Ảnh đăng ký được bảo vệ trong quá trình HR đối chiếu và mẫu khuôn mặt được mã hóa khi lưu.</p>' +
    '<p>Trạng thái hiện tại: <strong>' + esc(statusText) + '</strong></p>' + (faceState.status === 'rejected' && faceState.rejection_reason ? '<div class="err">Lý do từ chối: ' + esc(faceState.rejection_reason) + '</div>' : '') +
    '<div style="display:grid;grid-template-columns:minmax(0,2fr) minmax(240px,1fr);gap:18px;align-items:start"><div><video id="kioskVideo" muted playsinline style="width:100%;max-height:420px;background:#102938;border-radius:16px;object-fit:cover"></video><div id="kioskStatus" class="mut" style="margin-top:10px">Chưa mở camera.</div></div><div>' +
    '<label style="display:flex;gap:8px;align-items:flex-start"><input id="kioskConsent" type="checkbox" style="width:auto;margin-top:5px"><span>Tôi đồng ý gửi 3 ảnh khuôn mặt lên hệ thống nội bộ để xác minh chấm công.</span></label>' +
    '<p class="mut">' + esc(attendanceMessage) + '</p>' + punchControls +
    (captureAllowed ? '<button class="btn g" onclick="kioskStart(\'enroll\')" style="width:100%;margin-top:8px">Mở camera đăng ký</button><button class="btn g" onclick="kioskCaptureSample()" style="width:100%;margin-top:8px">Chụp 3 ảnh (<span id="kioskSampleCount">0</span>/3)</button><button class="btn" onclick="kioskEnroll()" style="width:100%;margin-top:8px">Gửi hồ sơ chờ HR duyệt</button>' : '') +
    (faceState.status === 'approved' ? '<button class="btn g" onclick="kioskRequestReEnroll(' + Number(faceState.employee_id) + ')" style="width:100%;margin-top:8px">Yêu cầu đăng ký lại</button>' : '') +
    '</div></div></div>';
  $('v').innerHTML = h;
  if (mng()) {
    var pendingCount = reviewFaces.filter(function (face) { return face.status === 'pending' || face.status === 're_enroll_pending'; }).length;
    var faceRows = reviewFaces.map(function (face) {
      var image = face.status === 'pending' || face.status === 're_enroll_pending'
        ? '<button class="btn g s" onclick="kioskReviewImage(' + face.employee_id + ')">Xem ảnh</button>'
        : '<span class="mut">Ảnh đã xóa</span>';
      var duplicateWarning = Array.isArray(face.possible_duplicate_with) && face.possible_duplicate_with.length
        ? '<small class="err" style="display:block">Khả năng trùng, cần HR xác minh với: ' + face.possible_duplicate_with.map(function (duplicate) {
          return esc((duplicate.code ? duplicate.code + ' · ' : '') + (duplicate.name || ('nhân viên #' + duplicate.employee_id)));
        }).join(', ') + '. Check-in/out bị khóa với hồ sơ này.</small>'
        : '';
      var actions = face.status === 'pending'
          ? '<button class="btn s" onclick="kioskDecision(' + face.employee_id + ',\'approved\')">Duyệt</button> <button class="btn r s" onclick="kioskDecision(' + face.employee_id + ',\'rejected\')">Từ chối</button>'
          : face.status === 're_enroll_pending' && face.has_pending_image
            ? '<button class="btn s" onclick="kioskDecision(' + face.employee_id + ',\'approved\')">Duyệt</button> <button class="btn r s" onclick="kioskDecision(' + face.employee_id + ',\'rejected\')">Từ chối</button>'
          : face.status === 're_enroll_pending'
            ? '<button class="btn g s" onclick="kioskReopen(' + face.employee_id + ')">Mở đăng ký lại</button> <button class="btn r s" onclick="kioskDecision(' + face.employee_id + ',\'rejected\')">Từ chối yêu cầu</button>'
            : face.status === 'approved' && Array.isArray(face.possible_duplicate_with) && face.possible_duplicate_with.length
              ? '<button class="btn r s" onclick="kioskDecision(' + face.employee_id + ',\'rejected\')">Tạm khóa mẫu trùng</button>'
              : '<span class="mut">—</span>';
      return '<div class="li"><span><strong>' + esc(face.employee.code + ' · ' + face.employee.name) + '</strong><small class="mut">' +
        esc(faceReviewStatusText(face)) + ' · đã cập nhật ' + face.version +
        '</small>' + duplicateWarning + '</span><span>' + image + ' ' + actions + '</span></div>';
    }).join('');
    $('v').innerHTML += '<div class="card" style="margin-top:16px"><h2>Danh sách khuôn mặt <span class="tag t-wa">' +
      pendingCount + ' chờ duyệt</span></h2>' + (faceRows || '<p class="empty">Chưa có hồ sơ khuôn mặt nào.</p>') + '</div>';
  }
}
