const express = require("express");
const fs = require("fs");
const path = require("path");
const router = express.Router();
const pool = require("../config/database");
const trashBin = require("../services/trashBin.service");
const contractorSvc = require("../services/contractorPortal.service");

const dataDir = path.join(__dirname, "../data");
const dbFile = path.join(dataDir, "bidding_projects.json");
const legacyDbFile = path.join(dataDir, "projects.json");
const teamsFile = path.join(dataDir, "contractor_teams.json");
const bidsFile = path.join(dataDir, "project_bids.json");
const handoverFile = path.join(dataDir, "bidding_handovers.json");

const DEFAULT_TEAMS = [
    {
        id: 1,
        code: "TEAM-01",
        name: "Đội Kỹ Thuật Solar Fast",
        type: "CONSTRUCTION",
        leader: "Phạm Hoàng Nam",
        phone: "0903112233",
        email: "solarfast@gmail.com",
        coverage_areas: "TP.HCM, Bình Dương, Đồng Nai, Long An",
        member_count: 6,
        rating_avg: 5.0,
        total_projects_done: 18,
        skills: "Thi công trọn gói Hybrid/On-grid mái tôn, mái ngói, mái bằng, đo tiếp địa < 4 Ohm, cài đặt App Inverter",
        bank_info: "MB Bank - 0903112233 - Pham Hoang Nam",
        status: "ACTIVE"
    },
    {
        id: 2,
        code: "TEAM-02",
        name: "Đơn Vị Giám Sát EPC Pro",
        type: "SUPERVISOR",
        leader: "Nguyễn Văn Giám Sát",
        phone: "0908889900",
        email: "epcpro.supervision@gmail.com",
        coverage_areas: "Toàn Quốc",
        member_count: 4,
        rating_avg: 5.0,
        total_projects_done: 25,
        skills: "Giám sát an toàn điện, đo kiểm Fluke, kiểm định chất lượng thi công EPC",
        bank_info: "Techcombank - 190333444555 - Nguyen Van Giam Sat",
        status: "ACTIVE"
    },
    {
        id: 3,
        code: "TEAM-03",
        name: "Nhà Cung Cấp Pin & Inverter SunPower",
        type: "SUPPLIER",
        leader: "Trần Cung Ứng",
        phone: "0912334455",
        email: "sunpower.supplier@gmail.com",
        coverage_areas: "Miền Nam & Miền Trung",
        member_count: 10,
        rating_avg: 4.9,
        total_projects_done: 42,
        skills: "Cung cấp sỉ tấm pin Canadian/Jinko/Longi, biến tần Deye/Solis/Growatt, phụ kiện nhôm",
        bank_info: "Vietcombank - 007100998877 - Tran Cung Ung",
        status: "ACTIVE"
    }
];

// Đảm bảo các file lưu trữ tồn tại
const initDB = () => {
    try {
        if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
        if (!fs.existsSync(teamsFile)) {
            fs.writeFileSync(teamsFile, "[]", "utf8");
        }
        if (!fs.existsSync(dbFile)) {
            if (fs.existsSync(legacyDbFile)) {
                fs.copyFileSync(legacyDbFile, dbFile);
            } else {
                fs.writeFileSync(dbFile, "[]", "utf8");
            }
        }
        if (!fs.existsSync(bidsFile)) fs.writeFileSync(bidsFile, "[]", "utf8");
        if (!fs.existsSync(handoverFile)) fs.writeFileSync(handoverFile, "[]", "utf8");
    } catch(e) {
        console.error("Lỗi khởi tạo bidding DB files:", e);
    }
};
initDB();

function readDB(file) {
    try {
        if (!fs.existsSync(file)) return [];
        return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch(e) { return []; }
}
function writeDB(file, data) {
    fs.writeFileSync(file, JSON.stringify(data, null, 2), "utf8");
}

// Helper: Phân quyền & bảo mật thông tin (Data Masking — Allowlist chặt cho vai trò ngoài công ty)
function maskProjectForRole(p, role = 'ADMIN', teamId = null) {
    if (!p) return null;
    const isInternal = ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'QUAN_LY', 'SALE_ADMIN', 'KE_TOAN'].includes(role);
    const isAwarded = teamId && (
        Number(p.assigned_contractor_id) === Number(teamId) || 
        Number(p.assigned_supervisor_id) === Number(teamId) || 
        Number(p.assigned_supplier_id) === Number(teamId)
    );

    // Nếu là Nhân sự nội bộ ERP -> Giữ thông tin đầy đủ (nhưng luôn ẩn token_hash của Magic Link)
    if (isInternal) {
        const clean = { ...p, is_unlocked: true, magic_link_info: contractorSvc.safeMagicLinkErpInfo(p) };
        delete clean.magic_link;
        return clean;
    }

    // Nếu là Nhà thầu đã được giao dự án -> CHỈ mở thông tin công trình & tiền công của đội đó (tuyệt đối khóa giá hợp đồng, giá vốn, lãi lỗ!)
    if (isAwarded) {
        return contractorSvc.sanitizeProjectForAwardedContractor(p, teamId, p.handover_data || null);
    }

    // Đối với các nhà thầu xem trên Sàn Đấu Thầu (Marketplace) -> Khóa toàn bộ PII khách + tài chính
    return contractorSvc.sanitizeProjectForMarketplace(p, p.my_bid || null, p.bids_count || 0);
}

// 1. GET /api/bidding/projects (Admin & Quản Lý Dự Án - Lấy danh sách kèm số lượng hồ sơ thầu)
router.get("/projects", (req, res) => {
    try {
        let projects = readDB(dbFile);
        const activeCompanyCode = String(
            (req.company && req.company.code) ||
            (req.user && req.user.active_company_code) ||
            'HQ'
        ).toUpperCase().trim() || 'HQ';
        const isHoldingAdmin = Boolean(req.user && req.user.is_holding_admin);
        // Cô lập danh sách dự án theo công ty/chi nhánh (chi nhánh chỉ thấy dự án của mình; Hội sở thấy dự án HQ hoặc tất cả nếu Holding Admin)
        if (activeCompanyCode !== 'HQ') {
            projects = projects.filter(p => String(p.company_code || 'HQ').toUpperCase().trim() === activeCompanyCode);
        } else if (!isHoldingAdmin) {
            projects = projects.filter(p => String(p.company_code || 'HQ').toUpperCase().trim() === 'HQ');
        }
        const teams = readDB(teamsFile);
        const bids = readDB(bidsFile);
        const handovers = readDB(handoverFile);
        const role = (req.user && req.user.role) ? req.user.role : (req.headers['x-user-role'] || req.query.role || 'GUEST');
        const teamId = req.query.team_id ? Number(req.query.team_id) : null;

        projects.sort((a, b) => Number(b.id) - Number(a.id));

        const enriched = projects.map(p => {
            const team = teams.find(t => Number(t.id) === Number(p.assigned_contractor_id));
            const sup = teams.find(t => Number(t.id) === Number(p.assigned_supervisor_id));
            const supp = teams.find(t => Number(t.id) === Number(p.assigned_supplier_id));
            const ho = handovers.find(h => Number(h.project_id) === Number(p.id));
            const projectBids = bids.filter(b => Number(b.project_id) === Number(p.id));

            const item = {
                ...p,
                contractor_info: team || null,
                supervisor_info: sup || null,
                supplier_info: supp || null,
                handover_data: ho || null,
                bids_count: projectBids.length,
                bids: ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'QUAN_LY'].includes(role) ? projectBids : undefined
            };

            return maskProjectForRole(item, role, teamId);
        });

        res.json({ success: true, data: enriched });
    } catch(err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 2. GET /api/bidding/marketplace (Sàn Đấu Thầu - Dành cho các bên xem dự án mở thầu)
router.get("/marketplace", (req, res) => {
    try {
        let projects = readDB(dbFile);
        const teams = readDB(teamsFile);
        const bids = readDB(bidsFile);
        const role = req.headers['x-user-role'] || req.query.role || 'NHA_THAU_THI_CONG';
        const teamId = req.query.team_id ? Number(req.query.team_id) : null;

        // Chỉ hiển thị các dự án công ty CHỦ ĐỘNG bật mời thầu công khai (is_public_bidding === true)
        // Các dự án công ty tự thi công (execution_mode === 'INTERNAL' hoặc is_public_bidding === false) tuyệt đối KHÔNG hiện lên Sàn!
        let marketProjects = projects.filter(p => {
            if (p.is_public_bidding === true) return true;
            if (p.is_public_bidding === false || p.execution_mode === 'INTERNAL') return false;
            return p.status === 'OPEN_BIDDING' && !p.assigned_contractor_id;
        });
        marketProjects.sort((a, b) => Number(b.id) - Number(a.id));

        const enriched = marketProjects.map(p => {
            const projectBids = bids.filter(b => Number(b.project_id) === Number(p.id));
            const myBid = teamId ? projectBids.find(b => Number(b.team_id) === Number(teamId)) : null;

            const item = {
                ...p,
                bids_count: projectBids.length,
                my_bid: myBid || null
            };

            return maskProjectForRole(item, role, teamId);
        });

        res.json({ success: true, data: enriched });
    } catch(err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 3. GET /api/bidding/my-projects (Dành riêng cho Nhà Thầu đã trúng thầu / được giao việc)
router.get("/my-projects", (req, res) => {
    try {
        let projects = readDB(dbFile);
        const handovers = readDB(handoverFile);
        const teams = readDB(teamsFile);
        const teamId = req.query.team_id ? Number(req.query.team_id) : 1; // Mặc định Đội 1 nếu demo

        // Lọc các dự án mà nhà thầu này là đội thi công, giám sát hoặc nhà cung cấp
        const myProjects = projects.filter(p => 
            Number(p.assigned_contractor_id) === teamId || 
            Number(p.assigned_supervisor_id) === teamId ||
            Number(p.assigned_supplier_id) === teamId
        );
        myProjects.sort((a, b) => Number(b.id) - Number(a.id));

        const enriched = myProjects.map(p => {
            const ho = handovers.find(h => Number(h.project_id) === Number(p.id));
            const team = teams.find(t => Number(t.id) === Number(p.assigned_contractor_id));
            return {
                ...p,
                contractor_info: team || null,
                handover_data: ho || null,
                is_unlocked: true // Đã trúng thầu thì mở khóa 100%
            };
        });

        res.json({ success: true, data: enriched });
    } catch(err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 4. GET /api/bidding/projects/:id (Chi tiết dự án)
router.get("/projects/:id", (req, res) => {
    try {
        const id = Number(req.params.id);
        const projects = readDB(dbFile);
        const p = projects.find(x => Number(x.id) === id);
        if (!p) return res.status(404).json({ success: false, error: "Không tìm thấy dự án" });

        const teams = readDB(teamsFile);
        const handovers = readDB(handoverFile);
        const bids = readDB(bidsFile);
        const role = (req.user && req.user.role) ? req.user.role : (req.headers['x-user-role'] || req.query.role || 'GUEST');
        const teamId = req.query.team_id ? Number(req.query.team_id) : null;

        const team = teams.find(t => Number(t.id) === Number(p.assigned_contractor_id));
        const ho = handovers.find(h => Number(h.project_id) === id);
        const projectBids = bids.filter(b => Number(b.project_id) === id);

        const enriched = {
            ...p,
            contractor_info: team || null,
            handover_data: ho || null,
            bids_count: projectBids.length,
            bids: ['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'QUAN_LY'].includes(role) ? projectBids : (teamId ? projectBids.filter(b => Number(b.team_id) === teamId) : [])
        };

        res.json({
            success: true,
            data: maskProjectForRole(enriched, role, teamId)
        });
    } catch(err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 5. POST /api/bidding/projects (Tạo / Đăng dự án mới)
router.post("/projects", (req, res) => {
    try {
        const projects = readDB(dbFile);
        const teams = readDB(teamsFile);
        const b = req.body;
        const newId = projects.length > 0 ? Math.max(...projects.map(d => Number(d.id) || 0)) + 1 : 1;

        const assignedContractorId = b.assigned_contractor_id ? Number(b.assigned_contractor_id) : null;
        const contractorTeam = teams.find(t => Number(t.id) === assignedContractorId);
        const status = b.status || (assignedContractorId ? "ASSIGNED" : "OPEN_BIDDING");

        const activeCompanyCode = String(
            (req.company && req.company.code) ||
            (req.user && req.user.active_company_code) ||
            'HQ'
        ).toUpperCase().trim() || 'HQ';
        const newProject = {
            id: newId,
            company_code: activeCompanyCode,
            project_code: b.project_code || ("DA-2026-" + String(newId).padStart(3, "0")),
            project_name: b.project_name || "Dự Án Solar EPC",
            customer_name: b.customer_name || "Khách Hàng",
            customer_phone: b.customer_phone || "",
            customer_contact_person: b.customer_contact_person || "",
            province_city: b.province_city || "TP. Hồ Chí Minh",
            district: b.district || "",
            address: b.address || "",
            distance_km: parseFloat(b.distance_km) || 0,
            gps_location: b.gps_location || "",
            customer_type: b.customer_type || "Nhà dân",
            system_type: b.system_type || "Hybrid",
            capacity_kwp: parseFloat(b.capacity_kwp) || 0,
            inverter_brand: b.inverter_brand || "Deye",
            inverter_qty: parseInt(b.inverter_qty) || 1,
            panel_brand: b.panel_brand || "Canadian Solar",
            panel_qty: parseInt(b.panel_qty) || 0,
            battery_kwh: parseFloat(b.battery_kwh) || 0,
            battery_brand: b.battery_brand || "",
            battery_qty: parseInt(b.battery_qty) || 0,
            roof_type: b.roof_type || "Mái tôn",
            roof_direction: b.roof_direction || "Hướng Nam",
            roof_pitch: b.roof_pitch || "15 độ",
            floor_count: b.floor_count || "2 tầng",
            ladder_access: b.ladder_access || "Lối thang bộ lên mái",
            labor_cost: parseFloat(b.labor_cost) || 0,
            assigned_contractor_id: assignedContractorId,
            assigned_contractor_name: contractorTeam ? contractorTeam.name : (b.assigned_contractor_name || "Nhân viên công ty tự thi công"),
            assigned_supervisor_id: b.assigned_supervisor_id ? Number(b.assigned_supervisor_id) : null,
            assigned_supervisor_name: b.assigned_supervisor_name || "Nhân viên công ty tự giám sát",
            assigned_supplier_id: b.assigned_supplier_id ? Number(b.assigned_supplier_id) : null,
            assigned_supplier_name: b.assigned_supplier_name || "SUNGO Hội Sở",
            expected_start_date: b.expected_start_date || "",
            expected_end_date: b.expected_end_date || "",
            sales_pic: b.sales_pic || "Admin",
            lead_engineer: b.lead_engineer || "Kỹ sư phụ trách",
            site_notes: b.site_notes || "",
            construction_requirements: b.construction_requirements || "",
            survey_photos: Array.isArray(b.survey_photos) ? b.survey_photos : [],
            bom_items: b.bom_items || [],
            work_scope: b.work_scope || [
                "Vận chuyển thiết bị và tấm pin lên mái an toàn",
                "Lắp ray nhôm và phụ kiện khung giàn",
                "Lắp đặt và đấu nối các chuỗi tấm pin DC",
                "Treo biến tần Inverter và tủ điện bảo vệ AC/DC",
                "Lắp đặt pin lưu trữ và kết nối BMS",
                "Đấu nối tiếp địa chống sét đạt tiêu chuẩn < 4 Ohm",
                "Cài đặt App giám sát, kết nối Wifi và cấu hình CT bám tải",
                "Dọn dẹp vệ sinh công trường và bàn giao"
            ],
            status: status,
            progress: 0,
            checkin_data: null,
            acceptance_documents: [],
            settlement_status: "Chưa thanh toán",
            settlement_amount: 0,
            evaluation: null,
            created_at: new Date().toISOString()
        };

        projects.push(newProject);
        writeDB(dbFile, projects);
        res.status(201).json({ 
            success: true, 
            data: newProject, 
            message: status === 'OPEN_BIDDING' ? "📢 Đã đăng dự án lên Sàn Đấu Thầu thành công!" : "🎉 Đã tạo dự án và chỉ định nhà thầu thành công!" 
        });
    } catch(err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 5.1 PUT /api/bidding/projects/:id (Cập nhật dự án, ảnh khảo sát và ghi chú)
router.put("/projects/:id", (req, res) => {
    try {
        const projectId = Number(req.params.id);
        let projects = readDB(dbFile);
        const pIndex = projects.findIndex(x => Number(x.id) === projectId);
        if (pIndex === -1) return res.status(404).json({ success: false, error: "Không tìm thấy dự án" });

        const b = req.body;
        const teams = readDB(teamsFile);
        let assignedContractorName = projects[pIndex].assigned_contractor_name;
        if (b.assigned_contractor_name !== undefined && String(b.assigned_contractor_name).trim() !== "") {
            assignedContractorName = String(b.assigned_contractor_name).trim();
        } else if (b.assigned_contractor_id !== undefined) {
            const team = teams.find(t => Number(t.id) === Number(b.assigned_contractor_id));
            assignedContractorName = team ? team.name : (b.assigned_contractor_id ? "Đội #" + b.assigned_contractor_id : "Nhân viên công ty tự thi công");
        }
        let assignedSupervisorName = projects[pIndex].assigned_supervisor_name;
        if (b.assigned_supervisor_name !== undefined && String(b.assigned_supervisor_name).trim() !== "") {
            assignedSupervisorName = String(b.assigned_supervisor_name).trim();
        } else if (b.assigned_supervisor_id !== undefined) {
            const team = teams.find(t => Number(t.id) === Number(b.assigned_supervisor_id));
            assignedSupervisorName = team ? team.name : "Nhân viên công ty tự giám sát";
        }
        let assignedSupplierName = projects[pIndex].assigned_supplier_name;
        if (b.assigned_supplier_name !== undefined && String(b.assigned_supplier_name).trim() !== "") {
            assignedSupplierName = String(b.assigned_supplier_name).trim();
        } else if (b.assigned_supplier_id !== undefined) {
            const team = teams.find(t => Number(t.id) === Number(b.assigned_supplier_id));
            assignedSupplierName = team ? team.name : "SUNGO Hội Sở";
        }

        projects[pIndex] = {
            ...projects[pIndex],
            ...b,
            id: projectId, // không đổi ID
            assigned_contractor_name: assignedContractorName,
            assigned_supervisor_name: assignedSupervisorName,
            assigned_supplier_name: assignedSupplierName,
            progress: b.progress !== undefined ? Math.min(100, Math.max(0, Number(b.progress) || 0)) : (projects[pIndex].progress || 0),
            labor_cost: b.labor_cost !== undefined ? Number(b.labor_cost) || 0 : (projects[pIndex].labor_cost || 0),
            contract_value: b.contract_value !== undefined ? Number(b.contract_value) || 0 : (projects[pIndex].contract_value || 0),
            equipment_revenue: b.equipment_revenue !== undefined ? Number(b.equipment_revenue) || 0 : (projects[pIndex].equipment_revenue || 0),
            construction_revenue: b.construction_revenue !== undefined ? Number(b.construction_revenue) || 0 : (projects[pIndex].construction_revenue || 0),
            capacity_kwp: b.capacity_kwp !== undefined ? Number(b.capacity_kwp) || 0 : (projects[pIndex].capacity_kwp || 0),
            battery_kwh: b.battery_kwh !== undefined ? Number(b.battery_kwh) || 0 : (projects[pIndex].battery_kwh || 0),
            survey_photos: Array.isArray(b.survey_photos) ? b.survey_photos : (projects[pIndex].survey_photos || []),
            checklist: Array.isArray(b.checklist) ? b.checklist : (projects[pIndex].checklist || []),
            project_logs: Array.isArray(b.project_logs) ? b.project_logs : (projects[pIndex].project_logs || []),
            bom_items: Array.isArray(b.bom_items) ? b.bom_items : (projects[pIndex].bom_items || []),
            updated_at: new Date().toISOString()
        };

        writeDB(dbFile, projects);
        res.json({ success: true, data: projects[pIndex], message: "✅ Đã cập nhật thông tin dự án thành công!" });
    } catch(err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 6. POST /api/bidding/projects/:id/bids (Nhà thầu / Giám sát / Cung cấp nộp báo giá chào thầu)
router.post("/projects/:id/bids", (req, res) => {
    try {
        const projectId = Number(req.params.id);
        const projects = readDB(dbFile);
        const p = projects.find(x => Number(x.id) === projectId);
        if (!p) return res.status(404).json({ success: false, error: "Không tìm thấy dự án đấu thầu" });

        const teams = readDB(teamsFile);
        const bids = readDB(bidsFile);
        const b = req.body;

        const teamId = Number(b.team_id) || 1;
        const team = teams.find(t => Number(t.id) === teamId);
        const newBidId = bids.length > 0 ? Math.max(...bids.map(x => Number(x.id) || 0)) + 1 : 1;

        const newBid = {
            id: newBidId,
            project_id: projectId,
            project_code: p.project_code,
            project_name: p.project_name,
            team_id: teamId,
            team_code: team ? team.code : ("TEAM-" + teamId),
            team_name: team ? team.name : (b.team_name || "Nhà Thầu"),
            team_leader: team ? team.leader : "",
            team_phone: team ? team.phone : "",
            team_rating: team ? team.rating_avg : 5.0,
            bidder_type: b.bidder_type || (team ? team.type : "CONSTRUCTION"),
            labor_price: parseFloat(b.labor_price) || 0,
            extra_cost: parseFloat(b.extra_cost) || 0,
            total_bid_amount: (parseFloat(b.labor_price) || 0) + (parseFloat(b.extra_cost) || 0),
            team_size: parseInt(b.team_size) || 4,
            estimated_days: parseFloat(b.estimated_days) || 2,
            warranty_months: parseInt(b.warranty_months) || 24,
            notes: b.notes || "",
            status: "PENDING",
            created_at: new Date().toISOString()
        };

        // Nếu nhà thầu đã gửi báo giá trước đó cho dự án này -> Cập nhật lại
        const existingIdx = bids.findIndex(x => Number(x.project_id) === projectId && Number(x.team_id) === teamId);
        if (existingIdx !== -1) {
            bids[existingIdx] = { ...bids[existingIdx], ...newBid, id: bids[existingIdx].id };
        } else {
            bids.push(newBid);
        }

        writeDB(bidsFile, bids);
        res.status(201).json({
            success: true,
            message: "🎉 Đã gửi hồ sơ báo giá đấu thầu thành công! Công ty sẽ duyệt và phản hồi.",
            data: newBid
        });
    } catch(err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 7. GET /api/bidding/projects/:id/bids (Lấy danh sách các báo giá của dự án)
router.get("/projects/:id/bids", (req, res) => {
    try {
        const projectId = Number(req.params.id);
        const bids = readDB(bidsFile);
        const role = (req.user && req.user.role) ? req.user.role : (req.headers['x-user-role'] || req.query.role || 'GUEST');
        const teamId = req.query.team_id ? Number(req.query.team_id) : null;

        let projectBids = bids.filter(b => Number(b.project_id) === projectId);
        if (!['ADMIN', 'SUPER_ADMIN', 'GIAM_DOC', 'QUAN_LY'].includes(role) && teamId) {
            projectBids = projectBids.filter(b => Number(b.team_id) === teamId);
        }

        res.json({ success: true, data: projectBids });
    } catch(err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 8. POST /api/bidding/projects/:id/award (Admin duyệt trúng thầu & đóng thầu)
router.post("/projects/:id/award", (req, res) => {
    try {
        const projectId = Number(req.params.id);
        const { bid_id, contractor_id, supervisor_id, supplier_id, labor_cost, notes } = req.body;

        let projects = readDB(dbFile);
        let teams = readDB(teamsFile);
        let bids = readDB(bidsFile);

        const pIndex = projects.findIndex(x => Number(x.id) === projectId);
        if (pIndex === -1) return res.status(404).json({ success: false, error: "Không tìm thấy dự án" });

        let winningContractorId = contractor_id ? Number(contractor_id) : null;
        let finalLaborCost = labor_cost !== undefined ? parseFloat(labor_cost) : projects[pIndex].labor_cost;

        // Nếu duyệt qua bid_id
        if (bid_id) {
            const bid = bids.find(b => Number(b.id) === Number(bid_id) && Number(b.project_id) === projectId);
            if (bid) {
                winningContractorId = Number(bid.team_id);
                finalLaborCost = Number(bid.total_bid_amount);
            }
        }

        const contractor = teams.find(t => Number(t.id) === Number(winningContractorId));
        const supervisor = supervisor_id ? teams.find(t => Number(t.id) === Number(supervisor_id)) : null;
        const supplier = supplier_id ? teams.find(t => Number(t.id) === Number(supplier_id)) : null;

        if (contractor) {
            projects[pIndex].assigned_contractor_id = Number(winningContractorId);
            projects[pIndex].assigned_contractor_name = contractor.name;
            projects[pIndex].assigned_contractor_phone = contractor.phone || "";
        } else if (bid_id) {
            const bid = bids.find(b => Number(b.id) === Number(bid_id) && Number(b.project_id) === projectId);
            if (bid) {
                projects[pIndex].assigned_contractor_id = bid.team_id ? Number(bid.team_id) : null;
                projects[pIndex].assigned_contractor_name = bid.team_name || "Đội thầu ngoài";
                projects[pIndex].assigned_contractor_phone = bid.team_phone || "";
            }
        }
        if (supervisor) {
            projects[pIndex].assigned_supervisor_id = Number(supervisor_id);
            projects[pIndex].assigned_supervisor_name = supervisor.name;
        }
        if (supplier) {
            projects[pIndex].assigned_supplier_id = Number(supplier_id);
            projects[pIndex].assigned_supplier_name = supplier.name;
        }
        if (finalLaborCost) {
            projects[pIndex].labor_cost = finalLaborCost;
            projects[pIndex].contractor_agreed_price = finalLaborCost;
        }

        // Đóng mời thầu công khai & chuyển sang chế độ Giao thầu ngoài
        projects[pIndex].execution_mode = "DIRECT_OUTSOURCE";
        projects[pIndex].is_public_bidding = false;
        projects[pIndex].status = "ASSIGNED";
        if (!Array.isArray(projects[pIndex].project_logs)) projects[pIndex].project_logs = [];
        projects[pIndex].project_logs.unshift({
            id: "LOG-" + Date.now(),
            author: (req.user && (req.user.full_name || req.user.username)) || "Quản trị",
            stage: "VAT_TU",
            text: `[Duyệt giao thầu ngoài] Giao cho ${projects[pIndex].assigned_contractor_name} • Giá khoán: ${Math.round(finalLaborCost || 0).toLocaleString("vi-VN")} đ`,
            created_at: new Date().toISOString()
        });
        if (notes) projects[pIndex].construction_requirements = (projects[pIndex].construction_requirements ? projects[pIndex].construction_requirements + '\n' : '') + notes;

        // Cập nhật trạng thái các bids
        bids.forEach(b => {
            if (Number(b.project_id) === projectId) {
                if (Number(b.team_id) === Number(winningContractorId)) {
                    b.status = "ACCEPTED";
                } else if (b.status === "PENDING") {
                    b.status = "REJECTED";
                }
            }
        });

        writeDB(dbFile, projects);
        writeDB(bidsFile, bids);

        res.json({
            success: true,
            message: `🎉 Đã duyệt trúng thầu cho "${contractor ? contractor.name : 'Nhà Thầu'}" với giá ${finalLaborCost.toLocaleString('vi-VN')} đ! Đã đóng thầu và bắt đầu triển khai.`,
            data: projects[pIndex]
        });
    } catch(err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 9. POST /api/bidding/projects/:id/checkin (Nhà thầu check-in GPS)
router.post("/projects/:id/checkin", (req, res) => {
    try {
        const projectId = Number(req.params.id);
        const { gps, address, note, photo_url } = req.body;

        let projects = readDB(dbFile);
        const pIndex = projects.findIndex(x => Number(x.id) === projectId);
        if (pIndex === -1) return res.status(404).json({ success: false, error: "Không tìm thấy dự án" });

        const checkinRecord = {
            timestamp: new Date().toISOString(),
            gps: gps || "10.8031, 106.7329",
            address: address || projects[pIndex].address,
            photo_url: photo_url || "",
            note: note || "Đội thợ đã có mặt tại hiện trường thi công."
        };

        projects[pIndex].checkin_data = checkinRecord;
        if (projects[pIndex].status === "ASSIGNED" || projects[pIndex].status === "NEW" || projects[pIndex].status === "OPEN_BIDDING") {
            projects[pIndex].status = "IN_PROGRESS";
        }
        if (projects[pIndex].progress === 0) {
            projects[pIndex].progress = 10;
        }
        // Tự động gộp ảnh & nhật ký check-in của đội thầu vào thẳng hồ sơ dự án
        if (!Array.isArray(projects[pIndex].survey_photos)) projects[pIndex].survey_photos = [];
        if (photo_url && !projects[pIndex].survey_photos.some(ph => (typeof ph === 'string' ? ph : ph.url) === photo_url)) {
            projects[pIndex].survey_photos.push({
                url: photo_url,
                name: "Ảnh Check-in Hiện Trường",
                caption: note || "Đội thầu check-in hiện trường",
                stage: "THI_CONG",
                source: "CONTRACTOR",
                uploaded_at: new Date().toISOString()
            });
        }
        if (!Array.isArray(projects[pIndex].project_logs)) projects[pIndex].project_logs = [];
        projects[pIndex].project_logs.unshift({
            id: "LOG-" + Date.now(),
            author: projects[pIndex].assigned_contractor_name || "Đội thi công",
            stage: "THI_CONG",
            text: `[Check-in GPS] ${note || "Đội thợ đã có mặt tại hiện trường thi công."}`,
            created_at: new Date().toISOString()
        });

        writeDB(dbFile, projects);
        res.json({ success: true, message: "✅ Check-in GPS hiện trường thành công!", data: checkinRecord });
    } catch(err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 10. POST /api/bidding/projects/:id/progress (Nhà thầu cập nhật % tiến độ)
router.post("/projects/:id/progress", (req, res) => {
    try {
        const projectId = Number(req.params.id);
        const { progress, status, stage_note } = req.body;

        let projects = readDB(dbFile);
        const pIndex = projects.findIndex(x => Number(x.id) === projectId);
        if (pIndex === -1) return res.status(404).json({ success: false, error: "Không tìm thấy dự án" });

        if (progress !== undefined) projects[pIndex].progress = Math.min(100, Math.max(0, parseInt(progress)));
        if (status) projects[pIndex].status = status;
        if (projects[pIndex].progress >= 100) projects[pIndex].status = "UNDER_INSPECTION";
        if (stage_note) {
            projects[pIndex].stage_note = stage_note;
            if (!Array.isArray(projects[pIndex].project_logs)) projects[pIndex].project_logs = [];
            projects[pIndex].project_logs.unshift({
                id: "LOG-" + Date.now(),
                author: projects[pIndex].assigned_contractor_name || "Kỹ thuật thi công",
                stage: "THI_CONG",
                text: `[Cập nhật ${projects[pIndex].progress}%] ${stage_note}`,
                created_at: new Date().toISOString()
            });
        }

        writeDB(dbFile, projects);
        res.json({ success: true, data: projects[pIndex], message: "✅ Đã cập nhật tiến độ dự án!" });
    } catch(err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 11. POST /api/bidding/projects/:id/handover (Lưu 6 ảnh hiện trường & Thông tin App Inverter)
router.post("/projects/:id/handover", (req, res) => {
    try {
        const projectId = Number(req.params.id);
        const b = req.body;

        let handovers = readDB(handoverFile);
        handovers = handovers.filter(x => Number(x.project_id) !== projectId);

        const newHandover = {
            id: handovers.length > 0 ? Math.max(...handovers.map(d => Number(d.id) || 0)) + 1 : 1,
            project_id: projectId,
            app_name: b.app_name || "",
            app_account: b.app_account || "",
            app_password: b.app_password || "",
            app_status: b.app_status || "HOẠT ĐỘNG MƯỢT MÀ",
            img_panels: b.img_panels || "",
            img_cabinet: b.img_cabinet || "",
            img_inverter: b.img_inverter || "",
            img_battery: b.img_battery || "",
            img_wiring: b.img_wiring || "",
            img_app: b.img_app || "",
            updated_at: new Date().toISOString()
        };

        handovers.push(newHandover);
        writeDB(handoverFile, handovers);

        // Cập nhật tiến độ dự án + tự động gộp toàn bộ ảnh nghiệm thu & thông tin App Inverter vào thẳng Hồ sơ Dự án
        let projects = readDB(dbFile);
        const pIndex = projects.findIndex(x => Number(x.id) === projectId);
        if (pIndex !== -1) {
            if (b.progress !== undefined) projects[pIndex].progress = parseInt(b.progress);
            if (projects[pIndex].progress >= 90 && projects[pIndex].status === "IN_PROGRESS") {
                projects[pIndex].status = "UNDER_INSPECTION";
            }
            if (!Array.isArray(projects[pIndex].survey_photos)) projects[pIndex].survey_photos = [];
            const handoverImgs = [
                { url: b.img_panels, name: "Ảnh Nghiệm Thu Tấm Pin" },
                { url: b.img_cabinet, name: "Ảnh Nghiệm Thu Tủ Điện" },
                { url: b.img_inverter, name: "Ảnh Nghiệm Thu Inverter" },
                { url: b.img_battery, name: "Ảnh Nghiệm Thu Pin Lưu Trữ" },
                { url: b.img_wiring, name: "Ảnh Nghiệm Thu Đi Dây & Tiếp Địa" },
                { url: b.img_app, name: "Ảnh Nghiệm Thu App Giám Sát" }
            ];
            for (const hi of handoverImgs) {
                if (hi.url && !projects[pIndex].survey_photos.some(ph => (typeof ph === 'string' ? ph : ph.url) === hi.url)) {
                    projects[pIndex].survey_photos.push({
                        url: hi.url,
                        name: hi.name,
                        caption: hi.name,
                        stage: "NGHIEM_THU",
                        source: "HANDOVER",
                        uploaded_at: new Date().toISOString()
                    });
                }
            }
            if (b.app_name || b.app_account) {
                projects[pIndex].app_monitor = {
                    app_name: b.app_name || "",
                    app_account: b.app_account || "",
                    app_password: b.app_password || "",
                    app_status: b.app_status || "HOẠT ĐỘNG MƯỢT MÀ"
                };
            }
            if (!Array.isArray(projects[pIndex].project_logs)) projects[pIndex].project_logs = [];
            projects[pIndex].project_logs.unshift({
                id: "LOG-" + Date.now(),
                author: projects[pIndex].assigned_contractor_name || "Đội thi công",
                stage: "NGHIEM_THU",
                text: `[Nộp ảnh nghiệm thu & App Inverter] Đã tải bộ ảnh hoàn công${b.app_name ? ` • App: ${b.app_name} (${b.app_account || ''})` : ''}`,
                created_at: new Date().toISOString()
            });
            writeDB(dbFile, projects);
        }

        res.json({ success: true, data: newHandover, message: "🎉 Đã lưu bộ 6 ảnh hiện trường và thông tin App Inverter thành công!" });
    } catch(err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 12. POST /api/bidding/projects/:id/documents (Tải lên tư liệu nghiệm thu bổ sung)
router.post("/projects/:id/documents", (req, res) => {
    try {
        const projectId = Number(req.params.id);
        const { name, file_url, notes, uploaded_by } = req.body;

        let projects = readDB(dbFile);
        const pIndex = projects.findIndex(x => Number(x.id) === projectId);
        if (pIndex === -1) return res.status(404).json({ success: false, error: "Không tìm thấy dự án" });

        if (!projects[pIndex].acceptance_documents) {
            projects[pIndex].acceptance_documents = [];
        }

        const docId = projects[pIndex].acceptance_documents.length + 1;
        const newDoc = {
            id: docId,
            name: name || "Tư liệu nghiệm thu mới",
            file_url: file_url || "",
            notes: notes || "",
            uploaded_by: uploaded_by || "Nhà thầu thi công",
            uploaded_at: new Date().toISOString()
        };

        projects[pIndex].acceptance_documents.push(newDoc);
        writeDB(dbFile, projects);

        res.status(201).json({ success: true, data: newDoc, message: "✅ Đã thêm tư liệu nghiệm thu thành công!" });
    } catch(err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 13. POST /api/bidding/projects/:id/evaluate (Duyệt nghiệm thu, chấm điểm & tất toán)
router.post("/projects/:id/evaluate", (req, res) => {
    try {
        const projectId = Number(req.params.id);
        const { rating_stars, criteria, comment, reviewer, settlement_status, settlement_amount } = req.body;

        let projects = readDB(dbFile);
        let teams = readDB(teamsFile);

        const pIndex = projects.findIndex(x => Number(x.id) === projectId);
        if (pIndex === -1) return res.status(404).json({ success: false, error: "Không tìm thấy dự án" });

        const evalRecord = {
            rating_stars: Math.min(5, Math.max(1, Number(rating_stars) || 5)),
            criteria: criteria || {
                speed_ontime: 5,
                quality_aesthetic: 5,
                safety_standard: 5,
                attitude_service: 5
            },
            reviewer: reviewer || "Kỹ Sư Trưởng SUNGO",
            review_date: new Date().toISOString().split("T")[0],
            comment: comment || "Đội thợ thi công đạt chuẩn chất lượng SUNGO."
        };

        projects[pIndex].evaluation = evalRecord;
        if (settlement_status) projects[pIndex].settlement_status = settlement_status;
        if (settlement_amount !== undefined) projects[pIndex].settlement_amount = parseFloat(settlement_amount);
        projects[pIndex].status = "COMPLETED";
        projects[pIndex].progress = 100;

        writeDB(dbFile, projects);

        // Tích lũy điểm vào hồ sơ nhà thầu
        const contractorId = projects[pIndex].assigned_contractor_id;
        if (contractorId) {
            const tIndex = teams.findIndex(t => Number(t.id) === Number(contractorId));
            if (tIndex !== -1) {
                const curRating = Number(teams[tIndex].rating_avg) || 5.0;
                const curDone = Number(teams[tIndex].total_projects_done) || 0;
                const newRating = Number((((curRating * curDone) + evalRecord.rating_stars) / (curDone + 1)).toFixed(1));
                
                teams[tIndex].rating_avg = newRating;
                teams[tIndex].total_projects_done = curDone + 1;
                writeDB(teamsFile, teams);
            }
        }

        res.json({
            success: true,
            message: "🌟 Đã duyệt nghiệm thu, chấm điểm & tất toán dự án thành công!",
            data: projects[pIndex]
        });
    } catch(err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 14. DELETE /api/bidding/projects/:id (Xóa 2 Lớp - Chuyển Dự Án vào Thùng Rác chờ Giám đốc duyệt)
router.delete("/projects/:id", async (req, res) => {
    try {
        const projectId = Number(req.params.id);
        let projects = readDB(dbFile);
        let bids = readDB(bidsFile);
        let handovers = readDB(handoverFile);

        const p = projects.find(x => Number(x.id) === projectId);
        if (!p) return res.status(404).json({ success: false, error: "Không tìm thấy dự án" });

        const relatedBids = bids.filter(x => Number(x.project_id) === projectId);
        const relatedHandovers = handovers.filter(x => Number(x.project_id) === projectId);

        await trashBin.moveToTrash(pool, {
            entity_type: "PROJECT",
            entity_label: "Dự án",
            original_id: projectId,
            item_code: p.project_code || ("DA-" + projectId),
            item_title: p.project_name || (`Dự án #${projectId}`),
            item_subtitle: `Khách hàng: ${p.customer_name || "---"} • Công suất: ${p.capacity_kwp || 0} kWp (${p.system_type || "Solar"})`,
            amount: parseFloat(p.labor_cost || p.settlement_amount || 0),
            source_module: "project-contractors",
            req,
            payload: {
                sub_type: "BIDDING_PROJECT",
                project: p,
                bids: relatedBids,
                handovers: relatedHandovers
            }
        });

        projects = projects.filter(x => Number(x.id) !== projectId);
        bids = bids.filter(x => Number(x.project_id) !== projectId);
        handovers = handovers.filter(x => Number(x.project_id) !== projectId);

        writeDB(dbFile, projects);
        try { writeDB(legacyDbFile, projects); } catch (e) {}
        writeDB(bidsFile, bids);
        writeDB(handoverFile, handovers);

        res.json({
            success: true,
            trashed: true,
            message: `🗑️ Đã chuyển dự án "${p.project_name || ('#' + projectId)}" vào Thùng Rác (Lớp 1)! Khi nào rảnh Giám đốc sẽ duyệt xóa vĩnh viễn hoặc khôi phục lại.`
        });
    } catch(err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 15. GET / POST / PUT / PATCH / DELETE /api/bidding/teams (Quản trị đầy đủ Danh bạ đội thầu & Tài khoản SUNGO Shop)
router.get("/teams", (req, res) => {
    try {
        const activeCode = getReqCompanyCode(req);
        const isHoldingAdmin = Boolean(req.user && req.user.is_holding_admin);
        const includeShared = req.query.include_shared === "1" || req.query.include_shared === "true";
        let teams = readDB(teamsFile);
        if (activeCode !== "HQ") {
            teams = teams.filter(t => {
                const tc = String(t.company_code || "HQ").toUpperCase().trim();
                if (tc === activeCode) return true;
                // Khi chọn đội thầu cho dự án (?include_shared=1), chi nhánh có thể chọn đội thầu toàn quốc đã được Hội sở duyệt (ACTIVE)
                if (includeShared && tc === "HQ" && String(t.status || "ACTIVE").toUpperCase() === "ACTIVE") return true;
                return false;
            });
        } else if (!isHoldingAdmin) {
            teams = teams.filter(t => String(t.company_code || "HQ").toUpperCase().trim() === "HQ");
        }
        const projects = readDB(dbFile).filter(p =>
            activeCode === "HQ" && isHoldingAdmin
                ? true
                : String(p.company_code || "HQ").toUpperCase().trim() === activeCode
        );

        const enriched = teams.map(t => {
            const safeT = contractorSvc.safeTeamErpDto(t);
            const matchedProjs = projects.filter(p =>
                Number(p.assigned_contractor_id) === Number(t.id) ||
                Number(p.assigned_supervisor_id) === Number(t.id) ||
                Number(p.assigned_supplier_id) === Number(t.id) ||
                (t.name && String(p.assigned_contractor_name || "").trim().toLowerCase() === String(t.name).trim().toLowerCase())
            );
            let totalAgreed = 0;
            let totalPaid = 0;
            for (const mp of matchedProjs) {
                totalAgreed += Math.round(parseFloat(mp.contractor_agreed_price || mp.labor_cost || 0) || 0);
                for (const fe of (Array.isArray(mp.finance_entries) ? mp.finance_entries : [])) {
                    if (fe.entry_type === "EXPENSE" && fe.sub_type === "CONTRACTOR_PAY") {
                        totalPaid += Math.round(parseFloat(fe.amount) || 0);
                    }
                }
            }
            const doneCount = matchedProjs.filter(p => p.status === "COMPLETED").length;
            const teamComp = String(t.company_code || "HQ").toUpperCase().trim();
            return {
                ...safeT,
                is_shared_hq_team: activeCode !== "HQ" && teamComp === "HQ",
                rating_avg: Number(t.rating_avg) || 5.0,
                assigned_projects_count: matchedProjs.length,
                completed_projects_count: doneCount,
                total_agreed_amount: totalAgreed,
                total_paid_amount: totalPaid,
                remaining_payable: Math.max(0, totalAgreed - totalPaid),
                recent_projects: matchedProjs.slice(0, 10).map(p => ({
                    id: p.id,
                    project_code: p.project_code,
                    project_name: p.project_name,
                    customer_name: p.customer_name,
                    status: p.status,
                    progress: p.progress || 0,
                    agreed_price: Math.round(parseFloat(p.contractor_agreed_price || p.labor_cost || 0) || 0)
                }))
            };
        });

        // Ưu tiên đẩy hồ sơ PENDING_APPROVAL lên đầu danh sách để Giám đốc duyệt nhanh
        enriched.sort((a, b) => {
            const pa = a.status === "PENDING_APPROVAL" ? 0 : 1;
            const pb = b.status === "PENDING_APPROVAL" ? 0 : 1;
            if (pa !== pb) return pa - pb;
            return Number(b.id) - Number(a.id);
        });

        res.json({ success: true, data: enriched });
    } catch(err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.post("/teams", (req, res) => {
    try {
        const teams = readDB(teamsFile);
        const b = req.body || {};
        const activeCode = getReqCompanyCode(req);
        const newId = teams.length > 0 ? Math.max(...teams.map(d => Number(d.id) || 0)) + 1 : 1;

        const newTeam = {
            id: newId,
            company_code: activeCode,
            code: b.code || ("TEAM-" + String(newId).padStart(2, "0")),
            name: String(b.name || "Đội Thi Công Mới").trim(),
            type: b.type || "CONSTRUCTION",
            leader: String(b.leader || "").trim(),
            phone: String(b.phone || "").trim(),
            email: String(b.email || "").trim(),
            coverage_areas: String(b.coverage_areas || "TP.HCM và lân cận").trim(),
            member_count: parseInt(b.member_count, 10) || 4,
            unit_price_per_kwp: Math.round(parseFloat(b.unit_price_per_kwp) || 0),
            rating_avg: Math.min(5, Math.max(1, parseFloat(b.rating_avg) || 5.0)),
            total_projects_done: parseInt(b.total_projects_done, 10) || 0,
            skills: String(b.skills || "Lắp đặt điện mặt trời dân dụng & công nghiệp").trim(),
            bank_info: String(b.bank_info || "").trim(),
            internal_note: String(b.internal_note || "").trim(),
            status: b.status || "ACTIVE",
            created_at: new Date().toISOString()
        };

        teams.push(newTeam);
        writeDB(teamsFile, teams);
        res.status(201).json({ success: true, data: newTeam, message: "✅ Đã lưu hồ sơ đội thầu mới!" });
    } catch(err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.put("/teams/:id", (req, res) => {
    try {
        const teamId = Number(req.params.id);
        const activeCode = getReqCompanyCode(req);
        const isHoldingAdmin = Boolean(req.user && req.user.is_holding_admin);
        const teams = readDB(teamsFile);
        const idx = teams.findIndex(t => Number(t.id) === teamId);
        if (idx === -1) return res.status(404).json({ success: false, error: "Không tìm thấy hồ sơ đội thầu" });
        const cur = teams[idx];
        const teamComp = String(cur.company_code || "HQ").toUpperCase().trim();
        if (activeCode !== "HQ" && teamComp !== activeCode) {
            return res.status(403).json({ success: false, error: "⛔ Không có quyền sửa đội thầu của công ty khác" });
        }
        if (activeCode === "HQ" && !isHoldingAdmin && teamComp !== "HQ") {
            return res.status(403).json({ success: false, error: "⛔ Không có quyền sửa đội thầu này" });
        }

        const b = req.body || {};
        teams[idx] = {
            ...cur,
            name: b.name !== undefined ? String(b.name).trim() : cur.name,
            type: b.type !== undefined ? b.type : cur.type,
            leader: b.leader !== undefined ? String(b.leader).trim() : cur.leader,
            phone: b.phone !== undefined ? String(b.phone).trim() : cur.phone,
            email: b.email !== undefined ? String(b.email).trim() : cur.email,
            coverage_areas: b.coverage_areas !== undefined ? String(b.coverage_areas).trim() : cur.coverage_areas,
            member_count: b.member_count !== undefined ? (parseInt(b.member_count, 10) || 1) : cur.member_count,
            unit_price_per_kwp: b.unit_price_per_kwp !== undefined ? Math.round(parseFloat(b.unit_price_per_kwp) || 0) : (cur.unit_price_per_kwp || 0),
            rating_avg: b.rating_avg !== undefined ? Math.min(5, Math.max(1, parseFloat(b.rating_avg) || 5)) : (cur.rating_avg || 5),
            skills: b.skills !== undefined ? String(b.skills).trim() : cur.skills,
            bank_info: b.bank_info !== undefined ? String(b.bank_info).trim() : cur.bank_info,
            internal_note: b.internal_note !== undefined ? String(b.internal_note).trim() : (cur.internal_note || ""),
            status: b.status !== undefined ? b.status : (cur.status || "ACTIVE"),
            updated_at: new Date().toISOString()
        };

        writeDB(teamsFile, teams);
        res.json({ success: true, data: teams[idx], message: "✅ Đã cập nhật hồ sơ đội thầu!" });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.patch("/teams/:id/status", (req, res) => {
    try {
        const teamId = Number(req.params.id);
        const activeCode = getReqCompanyCode(req);
        const isHoldingAdmin = Boolean(req.user && req.user.is_holding_admin);
        const teams = readDB(teamsFile);
        const idx = teams.findIndex(t => Number(t.id) === teamId);
        if (idx === -1) return res.status(404).json({ success: false, error: "Không tìm thấy hồ sơ đội thầu" });
        const teamComp = String(teams[idx].company_code || "HQ").toUpperCase().trim();
        if (activeCode !== "HQ" && teamComp !== activeCode) {
            return res.status(403).json({ success: false, error: "⛔ Không có quyền đổi trạng thái đội thầu của công ty khác" });
        }
        if (activeCode === "HQ" && !isHoldingAdmin && teamComp !== "HQ") {
            return res.status(403).json({ success: false, error: "⛔ Không có quyền đổi trạng thái đội thầu này" });
        }
        const nextStatus = String(req.body?.status || "ACTIVE").toUpperCase();
        teams[idx].status = ["ACTIVE", "PAUSED", "BLACKLIST", "PENDING_APPROVAL"].includes(nextStatus) ? nextStatus : "ACTIVE";
        // Khi tạm ngưng / khóa đội thầu -> lập tức tăng token_version để đá văng mọi phiên đang mở trên SUNGO Shop!
        if (teams[idx].status !== "ACTIVE") {
            teams[idx].portal_token_version = (Number(teams[idx].portal_token_version) || 1) + 1;
        } else {
            teams[idx].portal_enabled = true;
        }
        teams[idx].updated_at = new Date().toISOString();
        writeDB(teamsFile, teams);
        res.json({
            success: true,
            data: contractorSvc.safeTeamErpDto(teams[idx]),
            message: teams[idx].status === "ACTIVE"
                ? "✅ Đã mở lại hợp tác & quyền Cổng Nhà Thầu!"
                : "🔒 Đã tạm ngưng & thu hồi ngay quyền đăng nhập Cổng Nhà Thầu trên App!"
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// POST /api/bidding/teams/:id/approve (Duyệt hồ sơ Nhà thầu tự đăng ký từ SUNGO Shop)
router.post("/teams/:id/approve", (req, res) => {
    try {
        const teamId = Number(req.params.id);
        const activeCode = getReqCompanyCode(req);
        const isHoldingAdmin = Boolean(req.user && req.user.is_holding_admin);
        const teams = readDB(teamsFile);
        const idx = teams.findIndex(t => Number(t.id) === teamId);
        if (idx === -1) return res.status(404).json({ success: false, error: "Không tìm thấy hồ sơ đội thầu" });
        const teamComp = String(teams[idx].company_code || "HQ").toUpperCase().trim();
        if (activeCode !== "HQ" && teamComp !== activeCode) {
            return res.status(403).json({ success: false, error: "⛔ Không có quyền duyệt đội thầu của công ty khác" });
        }
        if (activeCode === "HQ" && !isHoldingAdmin && teamComp !== "HQ") {
            return res.status(403).json({ success: false, error: "⛔ Không có quyền duyệt đội thầu này" });
        }
        const actor = (req.user && (req.user.full_name || req.user.name || req.user.username)) || "Giám đốc";
        teams[idx].status = "ACTIVE";
        teams[idx].portal_enabled = true;
        teams[idx].approved_by = actor;
        teams[idx].approved_at = new Date().toISOString();
        teams[idx].updated_at = new Date().toISOString();
        writeDB(teamsFile, teams);
        res.json({
            success: true,
            data: contractorSvc.safeTeamErpDto(teams[idx]),
            message: `✅ Đã duyệt đội thầu "${teams[idx].name}"! Tài khoản đã được mở quyền xem Sàn Dự Án trên SUNGO Shop.`
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// POST /api/bidding/teams/:id/portal-link (Tạo link đặt mật khẩu 1 lần gửi Zalo cho đội trưởng)
router.post("/teams/:id/portal-link", (req, res) => {
    try {
        const teamId = Number(req.params.id);
        const activeCode = getReqCompanyCode(req);
        const isHoldingAdmin = Boolean(req.user && req.user.is_holding_admin);
        const teams = readDB(teamsFile);
        const cur = teams.find(t => Number(t.id) === teamId);
        if (!cur) return res.status(404).json({ success: false, error: "Không tìm thấy hồ sơ đội thầu" });
        const teamComp = String(cur.company_code || "HQ").toUpperCase().trim();
        if (activeCode !== "HQ" && teamComp !== activeCode) {
            return res.status(403).json({ success: false, error: "⛔ Không có quyền cấp tài khoản cho đội thầu công ty khác" });
        }
        if (activeCode === "HQ" && !isHoldingAdmin && teamComp !== "HQ") {
            return res.status(403).json({ success: false, error: "⛔ Không có quyền cấp tài khoản cho đội thầu này" });
        }
        if (!String(cur.phone || "").trim()) {
            return res.status(400).json({ success: false, error: "Hồ sơ đội thầu chưa có Số điện thoại! Vui lòng bấm Sửa để nhập SĐT đội trưởng trước." });
        }
        const actor = (req.user && (req.user.full_name || req.user.name || req.user.username)) || "Admin";
        const out = contractorSvc.createSetupLinkForTeam(teamId, actor, { resetSessions: Boolean(req.body && req.body.reset_sessions) });
        if (!out) return res.status(404).json({ success: false, error: "Không tìm thấy hồ sơ đội thầu" });
        res.json({
            success: true,
            message: "✅ Đã tạo Link kích hoạt tài khoản Cổng Nhà Thầu trên SUNGO Shop (hiệu lực 72 giờ)!",
            data: out
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// POST /api/bidding/teams/:id/revoke-portal (Thu hồi tức thì quyền đăng nhập Cổng Nhà Thầu trên SUNGO Shop)
router.post("/teams/:id/revoke-portal", (req, res) => {
    try {
        const teamId = Number(req.params.id);
        const activeCode = getReqCompanyCode(req);
        const isHoldingAdmin = Boolean(req.user && req.user.is_holding_admin);
        const teams = readDB(teamsFile);
        const idx = teams.findIndex(t => Number(t.id) === teamId);
        if (idx === -1) return res.status(404).json({ success: false, error: "Không tìm thấy hồ sơ đội thầu" });
        const teamComp = String(teams[idx].company_code || "HQ").toUpperCase().trim();
        if (activeCode !== "HQ" && teamComp !== activeCode) {
            return res.status(403).json({ success: false, error: "⛔ Không có quyền khóa tài khoản đội thầu công ty khác" });
        }
        if (activeCode === "HQ" && !isHoldingAdmin && teamComp !== "HQ") {
            return res.status(403).json({ success: false, error: "⛔ Không có quyền khóa tài khoản đội thầu này" });
        }
        teams[idx].portal_enabled = false;
        teams[idx].portal_setup_token_hash = null;
        teams[idx].portal_setup_expires_at = null;
        teams[idx].portal_token_version = (Number(teams[idx].portal_token_version) || 1) + 1;
        teams[idx].updated_at = new Date().toISOString();
        writeDB(teamsFile, teams);
        res.json({
            success: true,
            data: contractorSvc.safeTeamErpDto(teams[idx]),
            message: "🔒 Đã thu hồi & đá văng phiên đăng nhập App SUNGO Shop của đội thầu này ngay lập tức!"
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

router.delete("/teams/:id", (req, res) => {
    try {
        const teamId = Number(req.params.id);
        const activeCode = getReqCompanyCode(req);
        const teams = readDB(teamsFile);
        const target = teams.find(t => Number(t.id) === teamId);
        if (!target) return res.status(404).json({ success: false, error: "Không tìm thấy hồ sơ đội thầu" });
        const teamComp = String(target.company_code || "HQ").toUpperCase().trim();
        if (activeCode !== "HQ" && teamComp !== activeCode) {
            return res.status(403).json({ success: false, error: "⛔ Không có quyền xóa đội thầu của công ty khác" });
        }
        const remaining = teams.filter(t => Number(t.id) !== teamId);
        writeDB(teamsFile, remaining);
        res.json({ success: true, message: `🗑️ Đã xóa hồ sơ đội thầu "${target.name}"!` });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// ============================================================================
// TÀI CHÍNH & THU/CHI DỰ ÁN (Thu tiền khách theo đợt, Chi đội thầu & Phát sinh)
// Đồng bộ trực tiếp vào Sổ Quỹ (cash_transactions) & Sổ Chi (expenses) của đúng công ty
// ============================================================================
function getReqCompanyCode(req) {
    return String(
        (req.company && req.company.code) ||
        (req.user && req.user.active_company_code) ||
        'HQ'
    ).toUpperCase().trim() || 'HQ';
}

function assertProjectCompanyAccess(req, project) {
    const activeCode = getReqCompanyCode(req);
    const projCode = String(project.company_code || 'HQ').toUpperCase().trim() || 'HQ';
    const isHoldingAdmin = Boolean(req.user && req.user.is_holding_admin);
    if (activeCode === 'HQ' && isHoldingAdmin) return true;
    return activeCode === projCode;
}

async function computeProjectFinanceSummary(project) {
    let linkedOrder = null;
    if (pool && typeof pool.query === 'function' && (project.order_id || project.order_code)) {
        try {
            const ordRes = project.order_id
                ? await pool.query('SELECT id, order_code, status, COALESCE(total_amount,0) AS total_amount, COALESCE(cost_of_goods,0) AS cost_of_goods, COALESCE(paid_amount,0) AS paid_amount FROM orders WHERE id = $1 LIMIT 1', [project.order_id])
                : await pool.query('SELECT id, order_code, status, COALESCE(total_amount,0) AS total_amount, COALESCE(cost_of_goods,0) AS cost_of_goods, COALESCE(paid_amount,0) AS paid_amount FROM orders WHERE order_code = $1 LIMIT 1', [project.order_code]);
            if (ordRes.rows.length > 0) linkedOrder = ordRes.rows[0];
        } catch (_) {}
    }

    const entries = Array.isArray(project.finance_entries) ? project.finance_entries : [];
    const orderPaidAmount = linkedOrder ? Math.round(parseFloat(linkedOrder.paid_amount) || 0) : 0;
    const rawOrderTotal = linkedOrder ? Math.round(parseFloat(linkedOrder.total_amount) || 0) : 0;
    const constructionRevenue = Math.round(
        parseFloat(project.construction_revenue) ||
        parseFloat(project.labor_cost) ||
        0
    );
    const rawContract = Math.round(parseFloat(project.contract_value) || 0);
    let equipmentRevenue = Math.round(parseFloat(project.equipment_revenue) || 0);
    if (equipmentRevenue <= 0) {
        if (rawContract > 0 && rawContract >= constructionRevenue) {
            equipmentRevenue = Math.max(0, rawContract - constructionRevenue);
        } else if (rawOrderTotal > 0) {
            equipmentRevenue = rawOrderTotal;
        }
    }
    const contractValue = rawContract > 0 ? rawContract : (equipmentRevenue + constructionRevenue);
    const equipmentCost = linkedOrder && parseFloat(linkedOrder.cost_of_goods) > 0
        ? Math.round(parseFloat(linkedOrder.cost_of_goods) || 0)
        : Math.round(parseFloat(project.estimated_cost) || 0);

    let projectCollected = 0;
    let contractorPaid = 0;
    let siteExpenses = 0;
    for (const e of entries) {
        const amt = Math.round(parseFloat(e.amount) || 0);
        if (e.entry_type === 'INCOME') {
            projectCollected += amt;
        } else if (e.entry_type === 'EXPENSE') {
            if (e.sub_type === 'CONTRACTOR_PAY') contractorPaid += amt;
            else siteExpenses += amt;
        }
    }

    const totalCollected = projectCollected + orderPaidAmount;
    const remainingReceivable = Math.max(0, contractValue - totalCollected);
    const totalConstructionCost = contractorPaid + siteExpenses;
    const totalProjectCost = equipmentCost + totalConstructionCost;
    const actualProfit = contractValue - totalProjectCost;
    const profitMarginPct = contractValue > 0 ? Math.round((actualProfit / contractValue) * 1000) / 10 : 0;

    return {
        project_id: project.id,
        project_code: project.project_code,
        order_id: linkedOrder ? linkedOrder.id : (project.order_id || null),
        order_code: linkedOrder ? linkedOrder.order_code : (project.order_code || ''),
        order_status: linkedOrder ? linkedOrder.status : '',
        contract_value: contractValue,
        equipment_revenue: equipmentRevenue,
        construction_revenue: constructionRevenue,
        equipment_cost: equipmentCost,
        order_paid_amount: orderPaidAmount,
        project_collected: projectCollected,
        total_collected: totalCollected,
        remaining_receivable: remainingReceivable,
        contractor_paid: contractorPaid,
        site_expenses: siteExpenses,
        total_construction_cost: totalConstructionCost,
        total_project_cost: totalProjectCost,
        actual_profit: actualProfit,
        profit_margin_pct: profitMarginPct,
        entries: [...entries].sort((a, b) => String(b.date || b.created_at || '').localeCompare(String(a.date || a.created_at || '')))
    };
}

// GET /api/bidding/projects/:id/finance
router.get("/projects/:id/finance", async (req, res) => {
    try {
        const id = Number(req.params.id);
        const projects = readDB(dbFile);
        const project = projects.find(x => Number(x.id) === id);
        if (!project) return res.status(404).json({ success: false, error: "Không tìm thấy dự án" });
        if (!assertProjectCompanyAccess(req, project)) {
            return res.status(403).json({ success: false, error: "⛔ Không có quyền xem tài chính dự án của công ty/chi nhánh khác" });
        }
        const summary = await computeProjectFinanceSummary(project);
        res.json({ success: true, data: summary });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// POST /api/bidding/projects/:id/finance (Ghi nhận Thu khách hàng hoặc Chi đội thầu / Phát sinh công trình)
router.post("/projects/:id/finance", async (req, res) => {
    try {
        const id = Number(req.params.id);
        const projects = readDB(dbFile);
        const idx = projects.findIndex(x => Number(x.id) === id);
        if (idx === -1) return res.status(404).json({ success: false, error: "Không tìm thấy dự án" });
        const project = projects[idx];
        if (!assertProjectCompanyAccess(req, project)) {
            return res.status(403).json({ success: false, error: "⛔ Không có quyền cập nhật tài chính dự án của công ty/chi nhánh khác" });
        }

        const b = req.body || {};
        const entryType = String(b.entry_type || '').toUpperCase() === 'EXPENSE' ? 'EXPENSE' : 'INCOME';
        const amount = Math.round(parseFloat(String(b.amount || 0).replace(/[^\d.-]/g, '')) || 0);
        if (amount <= 0) {
            return res.status(400).json({ success: false, error: "Vui lòng nhập số tiền lớn hơn 0!" });
        }

        const subType = String(b.sub_type || (entryType === 'INCOME' ? 'CONSTRUCTION_FEE' : 'CONTRACTOR_PAY')).toUpperCase();
        const paymentMethod = String(b.payment_method || 'Chuyển khoản').trim();
        const sourceFund = String(b.source_fund || (paymentMethod.toLowerCase().includes('tiền mặt') ? 'TIEN_MAT' : 'TK_CONG_TY')).trim();
        const entryDate = String(b.date || new Date().toISOString().slice(0, 10)).slice(0, 10);
        const targetName = String(b.target_name || (entryType === 'INCOME' ? project.customer_name : (project.assigned_contractor_name || 'Đội thầu thi công'))).trim();
        const notes = String(b.notes || '').trim();
        const actorName = (req.user && (req.user.full_name || req.user.name || req.user.username)) || 'Admin';

        const subLabels = {
            DEPOSIT: 'Thu tiền cọc dự án',
            CONSTRUCTION_FEE: 'Thu tiền thi công & lắp đặt',
            EQUIPMENT_STAGE: 'Thu đợt giao vật tư dự án',
            HANDOVER: 'Thu nghiệm thu bàn giao dự án',
            CONTRACTOR_PAY: 'Chi trả đội thầu thi công',
            TRANSPORT: 'Chi vận chuyển / cẩu hàng công trình',
            EXTRA_MATERIAL: 'Chi vật tư phụ mua ngoài công trình',
            SITE_EXPENSE: 'Chi phí phát sinh công trình'
        };
        const label = subLabels[subType] || (entryType === 'INCOME' ? 'Thu tiền dự án' : 'Chi phí dự án');
        const fullNote = `[Dự án ${project.project_code}] ${label}${notes ? ' — ' + notes : ''}`;

        let cashTxId = null;
        let cashTxCode = null;
        let expenseId = null;

        // 1. Ghi nhận vào Sổ Quỹ (cash_transactions) của đúng công ty đang chọn
        if (pool && typeof pool.query === 'function') {
            try {
                cashTxCode = `${entryType === 'INCOME' ? 'PT' : 'PC'}-DA-${Date.now().toString().slice(-6)}`;
                const ctRes = await pool.query(
                    `INSERT INTO cash_transactions (
                        code, type, target_name, amount, notes, payment_method,
                        customer_id, category, tax_status, source_fund, order_id, order_code, created_at
                     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'KHONG_HOA_DON', $9, $10, $11, $12::timestamp)
                     RETURNING id`,
                    [
                        cashTxCode,
                        entryType === 'INCOME' ? 'THU' : 'CHI',
                        targetName,
                        amount,
                        fullNote,
                        paymentMethod,
                        entryType === 'INCOME' ? (project.customer_id || null) : null,
                        label,
                        sourceFund,
                        project.order_id || null,
                        project.order_code || null,
                        `${entryDate} 12:00:00`
                    ]
                );
                cashTxId = ctRes.rows[0]?.id || null;
            } catch (ctErr) {
                console.warn('[ProjectFinance] Lỗi ghi cash_transactions:', ctErr.message);
            }

            // 2. Nếu là khoản CHI (trả đội thầu / phát sinh công trình) -> ghi thêm vào Sổ Chi (expenses) để tính đúng Lãi/Lỗ báo cáo
            if (entryType === 'EXPENSE') {
                try {
                    const expCategory = subType === 'CONTRACTOR_PAY' ? 'CHI PHÍ ĐỘI THẦU THI CÔNG' : 'CHI PHÍ CÔNG TRÌNH DỰ ÁN';
                    const expRes = await pool.query(
                        `INSERT INTO expenses (
                            expense_date, category, description, vendor_name, has_invoice,
                            amount_before_tax, vat_rate, vat_amount, total_amount,
                            tax_status, source_fund, payment_type, notes, source_type, created_at
                         ) VALUES ($1::date, $2, $3, $4, false, $5, 0, 0, $5, 'KHONG_HOA_DON', $6, $7, $8, 'PROJECT_FINANCE', NOW())
                         RETURNING id`,
                        [
                            entryDate,
                            expCategory,
                            fullNote,
                            targetName,
                            amount,
                            sourceFund,
                            paymentMethod.toLowerCase().includes('tiền mặt') ? 'CASH' : 'BANK',
                            `Tạo từ Hồ sơ Dự án ${project.project_code} (${actorName})`
                        ]
                    );
                    expenseId = expRes.rows[0]?.id || null;
                } catch (expErr) {
                    console.warn('[ProjectFinance] Lỗi ghi expenses:', expErr.message);
                }
            }
        }

        const newEntry = {
            id: 'PF-' + Date.now(),
            entry_type: entryType,
            sub_type: subType,
            label,
            date: entryDate,
            amount,
            payment_method: paymentMethod,
            source_fund: sourceFund,
            target_name: targetName,
            notes,
            cash_tx_id: cashTxId,
            cash_tx_code: cashTxCode,
            expense_id: expenseId,
            created_by: actorName,
            created_at: new Date().toISOString()
        };

        if (!Array.isArray(project.finance_entries)) project.finance_entries = [];
        project.finance_entries.push(newEntry);

        const summary = await computeProjectFinanceSummary(project);
        project.settlement_amount = summary.total_collected;
        project.settlement_status = summary.remaining_receivable <= 0 && summary.contract_value > 0
            ? 'Đã thu đủ'
            : (summary.total_collected > 0 ? 'Đã thu 1 phần' : 'Chưa thanh toán');

        projects[idx] = project;
        writeDB(dbFile, projects);

        res.status(201).json({
            success: true,
            message: entryType === 'INCOME'
                ? `✅ Đã ghi nhận thu ${amount.toLocaleString('vi-VN')} đ cho dự án & đồng bộ Sổ Quỹ!`
                : `✅ Đã ghi nhận chi ${amount.toLocaleString('vi-VN')} đ cho dự án & đồng bộ Sổ Quỹ + Sổ Chi!`,
            entry: newEntry,
            data: summary
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// DELETE /api/bidding/projects/:id/finance/:entryId
router.delete("/projects/:id/finance/:entryId", async (req, res) => {
    try {
        const id = Number(req.params.id);
        const entryId = String(req.params.entryId || '');
        const projects = readDB(dbFile);
        const idx = projects.findIndex(x => Number(x.id) === id);
        if (idx === -1) return res.status(404).json({ success: false, error: "Không tìm thấy dự án" });
        const project = projects[idx];
        if (!assertProjectCompanyAccess(req, project)) {
            return res.status(403).json({ success: false, error: "⛔ Không có quyền xóa giao dịch dự án của công ty/chi nhánh khác" });
        }

        const list = Array.isArray(project.finance_entries) ? project.finance_entries : [];
        const target = list.find(e => String(e.id) === entryId);
        if (!target) return res.status(404).json({ success: false, error: "Không tìm thấy khoản thu/chi này" });

        // Xóa phiếu liên kết ở Sổ Quỹ & Sổ Chi để sổ sách kế toán luôn khớp 100%
        if (pool && typeof pool.query === 'function') {
            if (target.cash_tx_id) {
                await pool.query('DELETE FROM cash_transactions WHERE id = $1', [target.cash_tx_id]).catch(() => {});
            }
            if (target.expense_id) {
                await pool.query('DELETE FROM expenses WHERE id = $1', [target.expense_id]).catch(() => {});
            }
        }

        project.finance_entries = list.filter(e => String(e.id) !== entryId);
        const summary = await computeProjectFinanceSummary(project);
        project.settlement_amount = summary.total_collected;
        project.settlement_status = summary.remaining_receivable <= 0 && summary.contract_value > 0
            ? 'Đã thu đủ'
            : (summary.total_collected > 0 ? 'Đã thu 1 phần' : 'Chưa thanh toán');

        projects[idx] = project;
        writeDB(dbFile, projects);

        res.json({ success: true, message: "🗑️ Đã xóa khoản thu/chi dự án & đồng bộ lại Sổ Quỹ / Sổ Chi!", data: summary });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// POST /api/bidding/projects/:id/outsource-config (Cấu hình rõ chế độ: Nội bộ tự làm / Giao trực tiếp thầu ngoài / Mở mời thầu Sàn)
router.post("/projects/:id/outsource-config", (req, res) => {
    try {
        const projectId = Number(req.params.id);
        let projects = readDB(dbFile);
        const teams = readDB(teamsFile);
        const pIndex = projects.findIndex(x => Number(x.id) === projectId);
        if (pIndex === -1) return res.status(404).json({ success: false, error: "Không tìm thấy dự án" });
        if (!assertProjectCompanyAccess(req, projects[pIndex])) {
            return res.status(403).json({ success: false, error: "⛔ Không có quyền cấu hình dự án của chi nhánh khác" });
        }

        const b = req.body || {};
        const mode = String(b.execution_mode || "INTERNAL").toUpperCase();
        const actor = (req.user && (req.user.full_name || req.user.name || req.user.username)) || "Quản trị";
        const p = projects[pIndex];
        if (!Array.isArray(p.project_logs)) p.project_logs = [];

        if (mode === "INTERNAL") {
            p.execution_mode = "INTERNAL";
            p.is_public_bidding = false;
            p.assigned_contractor_id = null;
            p.assigned_contractor_name = String(b.assigned_contractor_name || "Nhân viên công ty tự thi công").trim();
            p.assigned_contractor_phone = "";
            p.contractor_agreed_price = 0;
            if (p.status === "OPEN_BIDDING") p.status = "ASSIGNED";
            p.project_logs.unshift({
                id: "LOG-" + Date.now(),
                author: actor,
                text: `[Chế độ thực hiện] Chuyển về Nhân viên công ty tự thi công (đã tắt mời thầu ngoài).`,
                created_at: new Date().toISOString()
            });
        } else if (mode === "DIRECT_OUTSOURCE") {
            const teamId = b.contractor_id ? Number(b.contractor_id) : null;
            const team = teamId ? teams.find(t => Number(t.id) === teamId) : null;
            const cName = String(b.contractor_name || (team ? team.name : "")).trim();
            const cPhone = String(b.contractor_phone || (team ? team.phone : "")).trim();
            const agreedPrice = Math.round(parseFloat(b.contractor_agreed_price) || 0);
            if (!cName) return res.status(400).json({ success: false, error: "Vui lòng chọn hoặc nhập tên đội thầu ngoài!" });

            p.execution_mode = "DIRECT_OUTSOURCE";
            p.is_public_bidding = false;
            p.assigned_contractor_id = teamId;
            p.assigned_contractor_name = cName;
            p.assigned_contractor_phone = cPhone;
            p.contractor_agreed_price = agreedPrice;
            if (agreedPrice > 0) p.labor_cost = agreedPrice;
            p.contractor_terms = String(b.contractor_terms || "").trim();
            if (p.status === "OPEN_BIDDING" || p.status === "NEW") p.status = "ASSIGNED";
            p.project_logs.unshift({
                id: "LOG-" + Date.now(),
                author: actor,
                text: `[Giao thầu ngoài trực tiếp] ${cName}${cPhone ? " (" + cPhone + ")" : ""} • Giá khoán: ${agreedPrice.toLocaleString("vi-VN")} đ`,
                created_at: new Date().toISOString()
            });
        } else if (mode === "MARKETPLACE") {
            const budget = Math.round(parseFloat(b.bidding_budget) || parseFloat(p.labor_cost) || 0);
            p.execution_mode = "MARKETPLACE";
            p.is_public_bidding = true;
            p.bidding_budget = budget;
            if (budget > 0) p.labor_cost = budget;
            p.bidding_deadline = String(b.bidding_deadline || "").trim();
            p.bidding_note = String(b.bidding_note || "").trim();
            p.project_logs.unshift({
                id: "LOG-" + Date.now(),
                author: actor,
                text: `[Mở mời thầu trên Sàn] Ngân sách dự kiến: ${budget.toLocaleString("vi-VN")} đ${p.bidding_deadline ? " • Hạn: " + p.bidding_deadline : ""}`,
                created_at: new Date().toISOString()
            });
        }

        p.updated_at = new Date().toISOString();
        projects[pIndex] = p;
        writeDB(dbFile, projects);
        res.json({ success: true, data: p, message: "✅ Đã cập nhật cấu hình thầu ngoài cho dự án!" });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// POST /api/bidding/projects/:id/manual-bid (Nhập hộ báo giá của đội thầu gửi qua Zalo/điện thoại để so sánh)
router.post("/projects/:id/manual-bid", (req, res) => {
    try {
        const projectId = Number(req.params.id);
        const projects = readDB(dbFile);
        const project = projects.find(x => Number(x.id) === projectId);
        if (!project) return res.status(404).json({ success: false, error: "Không tìm thấy dự án" });
        if (!assertProjectCompanyAccess(req, project)) {
            return res.status(403).json({ success: false, error: "⛔ Không có quyền thao tác dự án của chi nhánh khác" });
        }

        const b = req.body || {};
        const teamName = String(b.team_name || "").trim();
        const price = Math.round(parseFloat(b.total_bid_amount || b.labor_price) || 0);
        if (!teamName || price <= 0) {
            return res.status(400).json({ success: false, error: "Vui lòng nhập Tên đội thầu và Giá chào lớn hơn 0!" });
        }

        const bids = readDB(bidsFile);
        const newBidId = bids.length > 0 ? Math.max(...bids.map(x => Number(x.id) || 0)) + 1 : 1;
        const newBid = {
            id: newBidId,
            project_id: projectId,
            project_code: project.project_code,
            project_name: project.project_name,
            team_id: b.team_id ? Number(b.team_id) : null,
            team_name: teamName,
            team_phone: String(b.team_phone || "").trim(),
            team_rating: 5,
            bidder_type: "CONSTRUCTION",
            labor_price: price,
            extra_cost: 0,
            total_bid_amount: price,
            team_size: parseInt(b.team_size, 10) || 4,
            estimated_days: parseInt(b.estimated_days, 10) || 2,
            warranty_months: parseInt(b.warranty_months, 10) || 24,
            notes: String(b.notes || "Nhập báo giá ngoài (Zalo / Điện thoại)").trim(),
            source: "MANUAL",
            status: "PENDING",
            created_at: new Date().toISOString()
        };

        bids.push(newBid);
        writeDB(bidsFile, bids);
        res.status(201).json({ success: true, data: newBid, message: "✅ Đã thêm báo giá đội thầu vào bảng so sánh!" });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// DELETE /api/bidding/projects/:id/bids/:bidId (Xóa / Từ chối hồ sơ chào giá đội thầu)
router.delete("/projects/:id/bids/:bidId", (req, res) => {
    try {
        const projectId = Number(req.params.id);
        const bidId = Number(req.params.bidId);
        const projects = readDB(dbFile);
        const project = projects.find(x => Number(x.id) === projectId);
        if (!project) return res.status(404).json({ success: false, error: "Không tìm thấy dự án" });
        if (!assertProjectCompanyAccess(req, project)) {
            return res.status(403).json({ success: false, error: "⛔ Không có quyền thao tác dự án của chi nhánh khác" });
        }

        const bids = readDB(bidsFile);
        const filtered = bids.filter(b => !(Number(b.id) === bidId && Number(b.project_id) === projectId));
        writeDB(bidsFile, filtered);
        res.json({ success: true, message: "🗑️ Đã xóa hồ sơ chào giá đội thầu!" });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// POST /api/bidding/projects/:id/magic-link (Tạo Link nộp ảnh & cập nhật tiến độ gửi Zalo cho thợ thời vụ)
router.post("/projects/:id/magic-link", (req, res) => {
    try {
        const projectId = Number(req.params.id);
        const projects = readDB(dbFile);
        const project = projects.find(x => Number(x.id) === projectId);
        if (!project) return res.status(404).json({ success: false, error: "Không tìm thấy dự án" });
        if (!assertProjectCompanyAccess(req, project)) {
            return res.status(403).json({ success: false, error: "⛔ Không có quyền tạo link cho dự án của chi nhánh khác" });
        }
        if (String(project.status || "").toUpperCase() === "COMPLETED") {
            return res.status(400).json({ success: false, error: "Dự án đã hoàn tất nghiệm thu. Nếu cần mở lại, hãy chuyển bước trước khi tạo link." });
        }
        const actor = (req.user && (req.user.full_name || req.user.name || req.user.username)) || "Quản trị";
        const out = contractorSvc.createOrRefreshMagicLink(projectId, actor, req.body || {});
        if (!out) return res.status(404).json({ success: false, error: "Không tìm thấy dự án" });
        res.json({
            success: true,
            message: "✅ Đã tạo Link nộp ảnh nhanh + Mã PIN cho dự án! Anh copy gửi Zalo cho đội thợ là dùng được ngay.",
            data: out
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// DELETE /api/bidding/projects/:id/magic-link (Thu hồi & khóa Link nộp ảnh nhanh)
router.delete("/projects/:id/magic-link", (req, res) => {
    try {
        const projectId = Number(req.params.id);
        const projects = readDB(dbFile);
        const project = projects.find(x => Number(x.id) === projectId);
        if (!project) return res.status(404).json({ success: false, error: "Không tìm thấy dự án" });
        if (!assertProjectCompanyAccess(req, project)) {
            return res.status(403).json({ success: false, error: "⛔ Không có quyền thu hồi link dự án của chi nhánh khác" });
        }
        const actor = (req.user && (req.user.full_name || req.user.name || req.user.username)) || "Quản trị";
        const info = contractorSvc.revokeMagicLink(projectId, actor);
        res.json({
            success: true,
            message: "🔒 Đã thu hồi & khóa Link nộp ảnh của dự án này!",
            data: info
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

module.exports = router;
