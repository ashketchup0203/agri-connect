document.addEventListener("DOMContentLoaded", () => {
    
    // ==========================================
    // 1. TAB SWITCHING LOGIC
    // ==========================================
    const navLinks = document.querySelectorAll('.profile-nav a');
    const panes = document.querySelectorAll('.profile-pane');

    navLinks.forEach(link => {
        link.addEventListener('click', (e) => {
            e.preventDefault();

            // Remove active class from all links & hide all panes
            navLinks.forEach(l => l.classList.remove('active'));
            panes.forEach(p => p.classList.remove('active-pane'));

            // Add active class to clicked link
            link.classList.add('active');

            // Show the target pane
            const targetId = link.getAttribute('data-target');
            const targetPane = document.getElementById(targetId);
            if (targetPane) {
                targetPane.classList.add('active-pane');
            }
        });
    });

    // ==========================================
    // 2. LOAD FARMER'S ACTIVE LISTINGS
    // ==========================================
    const listingsGrid = document.getElementById('active-listings-grid');
    
    if (listingsGrid && typeof productData !== 'undefined') {
        // Find all products in the database where the farmer is Ash Allen-O'Hara
        const ashProducts = Object.keys(productData).filter(key => {
            return productData[key].farmerName.includes("Ash Allen-O'Hara");
        });

        // Loop through and build mini cards for each
        ashProducts.forEach(id => {
            const product = productData[id];
            
            const cardHTML = `
                <a href="product.html?id=${id}" class="card-link">
                    <article class="product-card" style="box-shadow: none; border: 1px solid rgba(0,0,0,0.1); height: 100%;">
                        <img src="${product.image}" alt="${product.title}" style="height: 120px;">
                        <div style="padding: 15px;">
                            <h4 style="font-size: 1rem; margin-bottom: 5px; color: var(--ink-black);">${product.title}</h4>
                            <p style="font-size: 0.85rem; font-weight: bold; color: var(--dark-spruce);">J$${product.price.toLocaleString('en-JM')} / ${product.unit}</p>
                        </div>
                    </article>
                </a>
            `;
            listingsGrid.innerHTML += cardHTML;
        });
    }

});